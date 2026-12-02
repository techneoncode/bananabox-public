import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { isClion } from '../util/host';
import { config } from '../util/config';
import {
  jsonEnd,
  parseSuggestion,
  pickableModels,
  type RecipeSuggestion,
} from '../domain/recipeSuggestion';

type Translate = (key: string, params?: Record<string, string | number>) => string;

const MODEL_KEY = 'bananabox.copilotModel.v1';
const CACHE_KEY = 'bananabox.copilotCache.v1';
const CACHE_SIZE = 20;
/** The answer is a short JSON object; past this the model is rambling and the stream is stopped. */
const MAX_ANSWER = 64 * 1024;
const COPILOT_EXTENSIONS = ['GitHub.copilot-chat', 'GitHub.copilot'];

export interface AskOptions<T> {
  /** The consent dialog's message, once the model and the request's size are known. */
  confirm: (model: string, tokens: number) => string;
  detail: string;
  justification: string;
  /** Throws when the answer is unusable; such an answer is not cached. */
  parse: (text: string) => T;
}

export interface CopilotAnswer<T> {
  value: T;
  model: string;
  tokens: number;
  cached: boolean;
}

interface SavedModel {
  id: string;
  name: string;
}

interface CacheEntry {
  key: string;
  text: string;
  tokens: number;
  model: string;
}

/**
 * `vscode.lm` is read through a cast instead of imported: the CLion host's
 * `vscode` shim has no language model API, and this keeps its bundle free of
 * any reference to it.
 */
function languageModels() {
  if (isClion) return null;

  const api = vscode as unknown as Partial<
    Pick<typeof vscode, 'lm' | 'LanguageModelChatMessage' | 'LanguageModelError'>
  >;
  return api.lm && typeof api.lm.selectChatModels === 'function' && api.LanguageModelChatMessage
    ? { lm: api.lm, Message: api.LanguageModelChatMessage, LMError: api.LanguageModelError }
    : null;
}

/**
 * Drafts reproduction commands with the user's own GitHub Copilot (VS Code
 * only). The user picks the model, sees every request before it leaves, and
 * nothing it drafts is saved or run without them. One request per click: no
 * retries, answers cached.
 */
export class CopilotRecipes implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private busy = false;

  constructor(
    private readonly memento: vscode.Memento,
    private readonly t: () => Translate,
  ) {
    const api = languageModels();
    if (!api) return;

    this.subscriptions.push(
      api.lm.onDidChangeChatModels(() => this.emitter.fire()),
      vscode.extensions.onDidChange(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('bananabox.copilotRecipes')) this.emitter.fire();
      }),
    );
  }

  /** Whether to offer the button. Never calls `selectChatModels`: that may open a consent dialog. */
  available(): boolean {
    return this.ready() && config.copilotRecipes();
  }

  /** Copilot is installed and usable, whatever the Reproduce tab's setting. */
  ready(): boolean {
    return !!languageModels()
      && COPILOT_EXTENSIONS.some(id => !!vscode.extensions.getExtension(id));
  }

  modelName(): string | null {
    const saved = this.memento.get<SavedModel>(MODEL_KEY);
    return saved && pickableModels([saved]).length ? saved.name : null;
  }

  /** Lets the user choose which Copilot model to use; must run from a user action (consent). */
  async pickModel(): Promise<vscode.LanguageModelChat | null> {
    const api = languageModels();
    if (!api) return null;

    const models = pickableModels(await api.lm.selectChatModels({ vendor: 'copilot' }));
    if (!models.length) throw new Error(this.t()('copilot.noModel'));

    const saved = this.memento.get<SavedModel>(MODEL_KEY);
    const items = models.map(model => ({
      label: model.name,
      description: model.family,
      detail: this.t()('copilot.modelDetail', { tokens: model.maxInputTokens }),
      picked: model.id === saved?.id,
      model,
    })).sort((a, b) => Number(b.picked) - Number(a.picked));
    const pick = await vscode.window.showQuickPick(items, {
      title: this.t()('copilot.pickTitle'),
      placeHolder: this.t()('copilot.pickPlaceholder'),
    });
    if (!pick) return null;

    await this.memento.update(MODEL_KEY, { id: pick.model.id, name: pick.model.name } satisfies SavedModel);
    this.emitter.fire();
    return pick.model;
  }

  private async model(): Promise<vscode.LanguageModelChat | null> {
    const api = languageModels();
    if (!api) return null;

    const saved = this.memento.get<SavedModel>(MODEL_KEY);
    // A utility model saved by an older version is asked again.
    if (saved && pickableModels([saved]).length) {
      const [model] = await api.lm.selectChatModels({ vendor: 'copilot', id: saved.id });
      if (model) return model;
    }
    return this.pickModel();
  }

  /**
   * Shows the request, sends it once if the user agrees, and returns validated
   * drafts. `null`: the user cancelled, nothing was sent.
   */
  async suggest(
    prompt: string,
    requested: ReadonlyArray<{ task: string; test: string }>,
    binary: string | null,
  ): Promise<RecipeSuggestion | null> {
    if (!this.available()) throw new Error(this.t()('copilot.unavailable'));

    const t = this.t();
    const answer = await this.ask([prompt], {
      confirm: (model, tokens) => t('copilot.confirm', { model, tokens, tests: requested.length }),
      detail: t('copilot.confirmDetail'),
      justification: t('copilot.justification'),
      parse: text => parseSuggestion(text, requested, binary),
    });
    return answer && { ...answer.value, model: answer.model, tokens: answer.tokens, cached: answer.cached };
  }

  /**
   * Shows one request, sends it if the user agrees and returns the parsed
   * answer, cached by prompt. `prompts` are candidates, best first: the first
   * that fits the model's input window is used. `null`: the user cancelled,
   * nothing was sent.
   */
  async ask<T>(prompts: readonly string[], o: AskOptions<T>): Promise<CopilotAnswer<T> | null> {
    const api = languageModels();
    if (!api || !this.ready()) throw new Error(this.t()('copilot.unavailable'));
    if (this.busy) return null;

    this.busy = true;
    try {
      const model = await this.model();
      if (!model) return null;
      const t = this.t();

      const cache = this.memento.get<CacheEntry[]>(CACHE_KEY) ?? [];
      let prompt = '', key = '', tokens = 0;
      let message: vscode.LanguageModelChatMessage | null = null;
      for (const candidate of prompts) {
        prompt = candidate;
        key = createHash('sha256').update(`${model.id}\u0000${prompt}`).digest('hex');
        const hit = cache.find(e => e.key === key);
        if (hit) {
          await this.memento.update(CACHE_KEY, [hit, ...cache.filter(e => e !== hit)]);
          return { value: o.parse(hit.text), model: hit.model, tokens: hit.tokens, cached: true };
        }

        const m = api.Message.User(prompt);
        tokens = await model.countTokens(m);
        if (tokens <= model.maxInputTokens) {
          message = m;
          break;
        }
      }
      if (!message) throw new Error(t('copilot.tooLong', { tokens, max: model.maxInputTokens }));

      for (;;) {
        const send = t('copilot.send');
        const show = t('copilot.showPrompt');
        const answer = await vscode.window.showWarningMessage(
          o.confirm(model.name, tokens),
          { modal: true, detail: o.detail },
          send,
          show,
        );
        if (answer === show) {
          await vscode.window.showTextDocument(
            await vscode.workspace.openTextDocument({ content: prompt, language: 'plaintext' }),
            { preview: true },
          );
          continue;
        }
        if (answer !== send) return null;
        break;
      }

      const cts = new vscode.CancellationTokenSource();
      let text = '';
      try {
        const response = await model.sendRequest([message], { justification: o.justification }, cts.token);
        for await (const part of response.text) {
          text += part;
          const start = text.indexOf('{');
          if ((start >= 0 && jsonEnd(text.slice(start)) >= 0) || text.length > MAX_ANSWER) {
            cts.cancel();
            break;
          }
        }
      } catch (e) {
        throw new Error(this.describe(e, api.LMError));
      } finally {
        cts.dispose();
      }

      // Parsed before caching: an answer that does not parse is never replayed from the cache.
      const value = o.parse(text);
      await this.memento.update(
        CACHE_KEY,
        [{ key, text, tokens, model: model.name }, ...cache].slice(0, CACHE_SIZE),
      );
      return { value, model: model.name, tokens, cached: false };
    } finally {
      this.busy = false;
    }
  }

  private describe(e: unknown, LMError: typeof vscode.LanguageModelError | undefined): string {
    const t = this.t();
    if (LMError && e instanceof LMError) {
      if (e.code === LMError.NoPermissions().code) return t('copilot.noPermission');
      if (e.code === LMError.Blocked().code) return t('copilot.blocked');
      if (e.code === LMError.NotFound().code) return t('copilot.notFound');
    }
    return t('copilot.failed', { error: e instanceof Error ? e.message : String(e) });
  }

  dispose(): void {
    this.subscriptions.forEach(s => s.dispose());
    this.emitter.dispose();
  }
}
