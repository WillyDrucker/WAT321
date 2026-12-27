/** What a tool call comes to. Claude reads the text as it stands. */
export interface ToolResult {
  body: string;
  error?: boolean;
}

export function failed(body: string): ToolResult {
  return { body, error: true };
}
