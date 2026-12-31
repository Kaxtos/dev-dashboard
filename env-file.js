// ─── .env files ───────────────────────────────────────────────────────────────
// Reads and updates a project's .env without disturbing it: comments, blank lines, the order
// of the lines and every value that was not changed stay exactly as they were written.

const KEY_NAME = /^[A-Za-z_][\w.-]*$/;

// Splits the file into entries. Each keeps its original lines; a variable also has its key,
// its value, the text before the value ("export KEY=") and any comment after it.
function readEnvEntries(content) {
  const lines = String(content).split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = /^(\s*(?:export\s+)?)([A-Za-z_][\w.-]*)(\s*=\s*)(.*)$/.exec(line);
    if (!m) { entries.push({ lines: [line] }); continue; }
    const [, lead, key, eq, rest] = m;
    const entry = { key, before: lead + key + eq, value: '', tail: '', lines: [line] };
    const quote = /^["'`]/.test(rest) ? rest[0] : null;
    if (quote) {
      const closing = new RegExp(`^([\\s\\S]*)\\${quote}(\\s*(?:#.*)?)$`);
      let body = rest.slice(1), end = i, found = closing.exec(body);
      // A quoted value may run over several lines (a private key, for example)
      while (!found && end + 1 < lines.length) {
        end++;
        body += '\n' + lines[end];
        found = closing.exec(body);
      }
      if (found) {
        entry.value = found[1];
        entry.tail = found[2];
        entry.lines = lines.slice(i, end + 1);
        i = end;
        entries.push(entry);
        continue;
      }
    }
    // Not quoted (or a quote that never closes): the value ends at an inline comment
    const plain = /^(.*?)(\s+#.*)?$/.exec(rest);
    entry.value = plain[1].trim();
    entry.tail = plain[2] || '';
    entries.push(entry);
  }
  return entries;
}

function parseEnvFile(content) {
  return readEnvEntries(content).filter(e => e.key).map(({ key, value }) => ({ key, value }));
}

// Quotes are added only when the value would be read back wrongly without them.
function formatEnvValue(value) {
  if (value.includes('\n')) return `"${value}"`;
  if (!/[\s#]/.test(value) && !/^["'`]/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  if (!value.includes('"')) return `"${value}"`;
  return value;
}

// A form field cannot hold line breaks, so a value spread over several lines comes back from
// the page on one line. That is not a change.
const sameValue = (a, b) => a === b || a.replace(/[\r\n]/g, '') === b.replace(/[\r\n]/g, '');

// Returns the new file text. `vars` is [{ key, value }]. With `replace`, variables that are in
// the file but not in `vars` are removed; without it they are kept.
function updateEnvContent(content, vars, replace) {
  const incoming = new Map();
  for (const v of vars) {
    const key = String(v?.key ?? '').trim();
    if (!key) continue;
    if (!KEY_NAME.test(key)) throw new Error(`"${key}" is not a valid name. Use letters, numbers and underscores, starting with a letter.`);
    incoming.set(key, String(v.value ?? ''));
  }

  const eol = String(content).includes('\r\n') ? '\r\n' : '\n';
  const entries = content ? readEnvEntries(content) : [];
  const out = [];
  const written = new Set();
  for (const entry of entries) {
    if (!entry.key) { out.push(...entry.lines); continue; }
    if (!incoming.has(entry.key)) { if (!replace) out.push(...entry.lines); continue; }
    const value = incoming.get(entry.key);
    written.add(entry.key);
    if (sameValue(entry.value, value)) out.push(...entry.lines);
    else out.push(...`${entry.before}${formatEnvValue(value)}${entry.tail}`.split('\n'));
  }

  const added = [...incoming].filter(([key]) => !written.has(key)).map(([key, value]) => `${key}=${formatEnvValue(value)}`);
  // New variables go at the end, before the file's final line break
  const endsWithBreak = out.length > 0 && out[out.length - 1] === '';
  if (endsWithBreak) out.pop();
  out.push(...added.flatMap(line => line.split('\n')));
  return out.length ? out.join(eol) + eol : '';
}

module.exports = { parseEnvFile, updateEnvContent };
