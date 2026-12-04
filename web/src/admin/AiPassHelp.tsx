/** Reminder of how a chair runs the AI pass (full setup in audit/DESKTOP.md). */
export function AiPassHelp() {
  return (
    <details className="help">
      <summary>How to run the AI pass</summary>
      <p className="small">
        The AI pass runs on a chair’s computer, in the Claude desktop app, and picks up every entry waiting for it (including any re-run you queue here).
      </p>
      <ol className="small">
        <li>Open Claude desktop. If <b>judgekit-audit</b> is not in the chat’s tools menu, it needs setting up first: see <code>audit/DESKTOP.md</code> in the judgekit-app repository.</li>
        <li>
          Start a <b>new chat</b> and turn off every other connector and extension in the tools menu (the team’s code is untrusted).
        </li>
        <li>
          Type <b>Audit the next entry.</b> or, for one entry, <b>Audit DX-004.</b> Allow the judgekit-audit tools when asked.
        </li>
        <li>Wait for one line saying it was sent. The result appears here. Then start a new chat for the next entry.</li>
      </ol>
      <p className="small muted">
        Instead of Claude desktop, <code>npm run audit</code> in the judgekit-app folder runs every waiting entry with Claude Code.
      </p>
    </details>
  );
}
