# AI pass in Claude desktop

Use this instead of `npm run audit` if you want to run the AI pass in the Claude desktop app, for example on an Enterprise account. It needs Node 22 or later and a copy of this repository. There is nothing to install.

## Set up (once)

1. Put the audit secret in `audit/.env`: copy `audit/.env.example`, then fill it in. That file is git-ignored.
2. Find the full path to Node by running `which node` in a terminal.
3. In Claude desktop, open **Settings → Developer → Edit Config**. This opens `claude_desktop_config.json`. Add the following, using your own paths:

   ```json
   {
     "mcpServers": {
       "judgekit-audit": {
         "command": "/full/path/to/node",
         "args": [
           "--env-file=/full/path/to/judgekit-app/audit/.env",
           "/full/path/to/judgekit-app/audit/mcp.mjs"
         ]
       }
     }
   }
   ```

4. Quit Claude desktop and open it again. **judgekit-audit** should now appear in the chat's tools menu. If it doesn't, your organisation may block local MCP servers; ask your admin.

## Run it

For each entry:

1. Start a **new chat**, with every other connector and extension turned off in the tools menu. A team's code is untrusted, so it shouldn't be able to reach your mail, files or anything else.
2. Type **Audit the next entry.** To redo one entry, type **Audit DX-004.**
3. Allow the judgekit-audit tools when Claude asks. The four read-only tools can be set to "always allow". Leave `submit_audit` set to ask, so you see each report before it is sent.
4. Wait until Claude says the report was sent. The result then appears on the entry's page in the admin panel.

## What it does

- `start_audit` downloads the entry's pinned source code and unpacks it into a temporary folder. Before Claude sees anything, it replaces symbolic links and renames any `CLAUDE.md`, `.claude` and `.mcp.json` files so they are read only as data. It then returns the same prompt and schema that `npm run audit` uses.
- Claude reads the code only through `list_files`, `read_file` and `grep`. These can't reach anything outside that entry's code and inputs folders. Nothing from the code is ever run.
- `submit_audit` checks the report against `schema.json`, posts it to the app, and deletes the temporary folder. A report that doesn't match the schema is not sent: Claude gets the list of problems and fixes them. `abandon_audit` records that an audit couldn't be finished, so it can be run again.
- The audit secret stays in the MCP server. Claude never sees it.

Unlike `npm run audit`, this can't switch off Claude desktop's other tools. That's why step 1 matters.
