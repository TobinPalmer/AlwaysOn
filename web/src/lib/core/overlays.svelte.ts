// Global overlay state (one instance of each overlay lives in App.svelte).

import type { AskContext } from './ai';

class Overlays {
  /** Spotlight-style command bar */
  command = $state<{ open: boolean; query: string }>({ open: false, query: '' });
  /** AI explanation sheet for a card */
  explain = $state<{ open: boolean; context: AskContext | null; question: string }>({ open: false, context: null, question: '' });

  openCommand(query = '') {
    this.command = { open: true, query };
  }
  closeCommand() {
    this.command = { ...this.command, open: false };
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
