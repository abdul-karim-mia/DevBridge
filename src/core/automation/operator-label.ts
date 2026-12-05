/** Sanitize the locally configured display label, never consume remote action arguments. */
export function cardAgentLabel(value?: string) {
  return (
    (value || 'AI agent')
      .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, 60) || 'AI agent'
  );
}
