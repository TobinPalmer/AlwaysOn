// Global overlay state (one instance of each overlay lives in App.svelte).

import type { AskContext } from './ai';

export interface CommandOpenOptions {
  /** send `query` to the assistant straight away (e.g. More's "Ask Gemini “…”" row) */
  submit?: boolean;
}

class Overlays {
  /** Spotlight-style command bar. `seq` bumps on every open so re-opening with the same query re-runs. */
  command = $state<{ open: boolean; query: string; submit: boolean; seq: number }>({ open: false, query: '', submit: false, seq: 0 });
  /** AI explanation sheet for a card */
  explain = $state<{ open: boolean; context: AskContext | null; question: string }>({ open: false, context: null, question: '' });

  openCommand(query = '', opts: CommandOpenOptions = {}) {
    this.command = { open: true, query, submit: !!opts.submit && !!query.trim(), seq: this.command.seq + 1 };
  }
  closeCommand() {
    this.command = { ...this.command, open: false, submit: false };
  }
  openExplain(context: AskContext, question?: string) {
    this.explain = {
      open: true,
      context,
      question: question ?? (context.title ? `Explain my ${context.title.toLowerCase()} right now` : 'What am I looking at?'),
    };
  }
  closeExplain() {
    this.explain = { ...this.explain, open: false };
  }
}

export const overlays = new Overlays();
