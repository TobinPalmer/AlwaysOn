// Tag prepended to computer-use vision prompts (plan.ts) so the mock (mock/input.ts) can tell them apart
// from ordinary "what's on my screen" questions. Kept dependency-free so the mock can import it.
export const AGENT_MARK = '[ao:input-agent]';
