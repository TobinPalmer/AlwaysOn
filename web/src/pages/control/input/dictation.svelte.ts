// Dictation via the Web Speech API (webkitSpeechRecognition on iOS Safari / Chrome). Where it's missing
// or refused (iOS home-screen apps often get `service-not-allowed`) `supported` turns false and the page
// points people at the keyboard's own mic key instead.
//
//   const d = new Dictation();  d.start({ oninterim, onfinal });  d.listening  d.stop()

interface Rec {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecCtor = new () => Rec;

const Ctor: RecCtor | undefined =
  typeof window === 'undefined' ? undefined : ((window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: RecCtor }).webkitSpeechRecognition);

export class Dictation {
  supported = $state(!!Ctor);
  listening = $state(false);
  interim = $state('');
  error = $state<string | null>(null);
  #rec: Rec | null = null;

  start(cb: { oninterim?: (t: string) => void; onfinal: (t: string) => void; onfail?: (why: string) => void }) {
    if (!Ctor) {
      this.supported = false;
      cb.onfail?.('unsupported');
      return;
    }
    this.stop();
    const rec = new Ctor();
    rec.lang = navigator.language || 'en-US';
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let fin = '';
      let mid = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) fin += r[0].transcript;
        else mid += r[0].transcript;
      }
      this.interim = mid;
      cb.oninterim?.(mid);
      if (fin.trim()) cb.onfinal(fin.trim());
    };
    rec.onerror = (e) => {
      this.error = e.error;
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.supported = false;
      if (e.error !== 'aborted' && e.error !== 'no-speech') cb.onfail?.(e.error);
    };
    rec.onend = () => {
      if (this.#rec !== rec) return;
      this.listening = false;
      this.interim = '';
      this.#rec = null;
    };
    try {
      rec.start();
      this.#rec = rec;
      this.listening = true;
      this.error = null;
    } catch {
      cb.onfail?.('start');
    }
  }

  stop() {
    const r = this.#rec;
    this.#rec = null;
    this.listening = false;
    this.interim = '';
    try {
      r?.stop();
    } catch {
      /* already stopped */
    }
  }
}
