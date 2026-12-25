// DEMO_WORST=1: the demo host with the least kind data its people could plausibly have: long
// names and paths with nowhere to break, one-letter ones, Japanese and Hebrew titles, emoji, 0, 1
// and 1,284 of something, a command of forty lines, answers in German, a folder that's gone.
// Every value is one a person or an agent could write, or the longest the host accepts (a
// session's name is up to 80 characters, a Space's up to 64). All made up.
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LONG_DIR = 'kundenbenachrichtigungseinstellungen-synchronisationsdienst';
const LONG_BRANCH = 'feature/PLAT-18472-benachrichtigungseinstellungen-fuer-enterprise-mandanten-vereinheitlichen';
const DEEP = 'packages/invoice-renderer/src/templates/enterprise/northwind-industries-holdings/InvoiceLineItemTableRowWithTaxBreakdownAndDiscounts.tsx';
const LONG_URL = 'https://example.com/workspaces/northwind-industries-holdings/projects/q3-launch/docs/9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f?tab=comments&filter=unresolved&assignee=bartholomew.fitzgerald';

/** Forty lines, as agents write them: loops, a here-document, long flags and an address. */
const FORTY = [
  'set -euo pipefail',
  'export RELEASE=2026.12.4-enterprise.17+build.20261224183022',
  'for tenant in northwind-industries-holdings contoso-pharmaceuticals-emea fabrikam-residences; do',
  '  for region in eu-central-1 us-east-1 ap-northeast-1; do',
  '    kubectl --context "arn:aws:eks:${region}:123456789012:cluster/orbit-production-${tenant}" \\',
  '      --namespace billing-invoice-renderer-production \\',
  '      set image deployment/invoice-renderer invoice-renderer=registry.example.com/orbit/invoice-renderer:${RELEASE}',
  '    kubectl --context "arn:aws:eks:${region}:123456789012:cluster/orbit-production-${tenant}" rollout status deployment/invoice-renderer --timeout=600s',
  '  done',
  'done',
  'cat > /tmp/verify.sql <<SQL',
  ...Array.from({ length: 22 }, (_, i) => `SELECT '${String(i + 1).padStart(2, '0')}' AS step, count(*) FROM invoices_2026_${String((i % 12) + 1).padStart(2, '0')} WHERE rendered_at IS NULL;`),
  'SQL',
  'psql "$DATABASE_URL" --file /tmp/verify.sql --set ON_ERROR_STOP=1',
  'rm -rf ./node_modules/.cache ./dist ./coverage',
  'git push --force-with-lease origin HEAD:release/2026.12.4-enterprise.17',
  'gh release create "$RELEASE" --notes-file CHANGELOG.md',
  "echo 'done'",
  'exit 0',
].join('\n');

/** An agent's own words on the buttons, in German: nothing in them to shorten. */
const GERMAN = [
  {
    header: 'Benachrichtigungen', question: 'Wie sollen die Benachrichtigungseinstellungen bestehender Enterprise-Mandanten beim Zusammenführen behandelt werden?', multiSelect: false,
    options: [
      { label: 'Bestehende Benachrichtigungseinstellungen unverändert übernehmen', description: 'Jede Mandantin behält ihre Einstellungen; neue Felder bekommen den Standardwert' },
      { label: 'Datenschutzgrundverordnungskonforme Standardeinstellungen erzwingen', description: 'Alles wird zurückgesetzt, und jede Administratorin bekommt eine E-Mail' },
      { label: 'Nachfragen', description: 'Beim nächsten Anmelden' },
    ],
  },
  {
    header: 'Umfang', question: 'Welche Bereiche?', multiSelect: true,
    options: [
      { label: 'Rechnungsempfängerbenachrichtigungen', description: '1.284 Empfänger' },
      { label: 'Zahlungsverzugsbenachrichtigungen', description: '' },
      { label: 'E', description: 'E-Mail' },
    ],
  },
];
const SHORT = [{ header: 'Q', question: 'OK?', multiSelect: false, options: [{ label: 'Y', description: '' }, { label: 'N', description: '' }] }];
const HEBREW = [{
  header: 'כתובת', question: 'איך להציג כתובת באנגלית (221B Baker Street, London NW1 6XE) בתוך חשבונית בעברית?', multiSelect: false,
  options: [
    { label: 'מימין לשמאל, עם המספר בסוף', description: 'כמו שאר החשבונית' },
    { label: 'כפי שנכתבה: 221B Baker Street', description: 'הכתובת נשארת משמאל לימין' },
  ],
}];

/** What the scripted agent plays in a folder: read from the checkout's .git, so no list of changes shows it. */
const scripts = {
  long: {
    turns: [
      { user: `Invoices for customers with more than 1,284 line items time out. Start at ${DEEP} and see ${LONG_URL} for the thread, bartholomew.fitzgerald@northwind-industries-holdings.example.com reported it.` },
      { think: 'The renderer measures every row before it lays any out.' },
      { read: DEEP },
      { bash: { command: `pnpm --filter @orbit/invoice-renderer exec vitest run ${DEEP.replace('.tsx', '.test.tsx')} --reporter=verbose --testNamePattern="renders 1,284 line items with a tax breakdown and discounts under two seconds"`, description: 'Run the one test that covers an invoice of 1,284 line items with tax breakdowns and discounts, with its timing', output: `FAIL ${DEEP.replace('.tsx', '.test.tsx')}\n  Error: Test timed out in 5000ms.\n${'0123456789abcdef'.repeat(20)}` }, isError: true },
      { edit: DEEP },
      { say: `The table measures each row on its own. I moved the measuring out of the loop in \`${DEEP}\`; see ${LONG_URL}.\n\n### Benachrichtigungseinstellungssynchronisationsdienstkonfiguration\n\n| Mandant | Zeilen | Vorher | Nachher | Verantwortlich | Konfigurationsschlüssel |\n|---|---:|---:|---:|---|---|\n| northwind-industries-holdings | 1,284 | 12,345,678.90 ms | 0 ms | bartholomew.fitzgerald@northwind-industries-holdings.example.com | \`billing.invoiceRenderer.lineItems.measurement.strategy\` |\n| x | 1 | 1 ms | 1 ms | J | \`a\` |\n\n- \`${'9f8e7d6c5b4a4c3d8e2f1a0b9c8d7e6f'.repeat(3)}\`\n- 請求書の明細が1,284行を超えると、PDFの出力が途中で止まる問題を修正しました。住所の折り返しも確認済みです。\n- תיקנתי את יישור הטבלה בדף החשבוניות (221B Baker Street) וגם את הסכום.\n\n\`\`\`json\n{"tenant":"northwind-industries-holdings","strategy":"measure-once","rows":1284,"url":"${LONG_URL}"}\n\`\`\`` },
    ],
  },
  forty: { turns: [{ user: 'Roll the renderer out to every tenant.' }, { say: 'This is the whole rollout, in one go:' }], permission: { command: FORTY, about: 'Roll the invoice renderer out to every enterprise tenant in every region, verify that each month has no unrendered invoices, and publish the release' } },
  german: { turns: [{ user: 'Führe die Benachrichtigungseinstellungen zusammen.' }, { say: 'Zwei Entscheidungen zuerst.' }], questions: GERMAN },
  short: { turns: [{ user: 'k' }, { say: '.' }], questions: SHORT },
  hebrew: { turns: [{ user: 'תקן את יישור הטבלה בדף החשבוניות' }, { say: 'שאלה אחת לפני שאתחיל.' }], questions: HEBREW },
  japanese: { turns: [{ user: '請求書のPDF出力で日本語の住所が途中で切れる問題を調査して、修正とテストを追加してください。' }, { say: '住所の折り返しは `overflow-wrap` だけでは足りません。明細の列幅を固定せず、文節ごとに改行するように変更しました。' }] },
  many: { turns: [{ user: 'Rename the generated locale files.' }, { say: 'Renamed 1,284 files.' }] },
};

const TITLES = {
  long: 'Fix the invoice renderer timing out for customers with more than 1,284 lines',
  unbroken: 'PLAT-18472_benachrichtigungseinstellungen_synchronisationsdienst_final_v2_reviewed',
  japanese: '請求書のPDF出力で日本語の住所が途中で切れる問題を調査して修正とテストを追加する',
  hebrew: 'תיקון יישור הטבלה בדף החשבוניות כשהכתובת באנגלית: 221B Baker Street',
  emoji: '👩🏽‍💻 Pairing with 🏳️‍🌈 & 🧑‍🧑‍🧒‍🧒: <b>onboarding</b> **copy** &amp; polish',
};

export async function seedWorst({ call, open, put, git, files, running, wait }) {
  const repo = (path, script, { branch, extra } = {}) => {
    const root = join(files, path);
    mkdirSync(root, { recursive: true });
    git(root, 'init', '-q', '-b', 'main');
    put(root, 'README.md', `# ${path.split('/').at(-1)}\n`);
    extra?.(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'Start');
    if (branch) git(root, 'checkout', '-q', '-b', branch);
    if (script) writeFileSync(join(root, '.git', 'demo-worst.json'), JSON.stringify(scripts[script]));
    return root;
  };
  const row = (i) => `  <Row key={${i}} label="Line ${i}" amount={${i * 10}} currency="EUR" taxBreakdown={taxes[${i}]} discounts={discounts[${i}]} onMeasure={(height) => measure(${i}, height)} />`;
  const long = repo(LONG_DIR, 'long', { branch: LONG_BRANCH, extra: (r) => put(r, DEEP, `export function InvoiceLineItemTableRowWithTaxBreakdownAndDiscounts() {\n  for (const row of rows) measure(row);\n${Array.from({ length: 60 }, (_, i) => row(i)).join('\n')}\n}\n`) });
  put(long, 'docs/Q3 Board Deck — FINAL (revised) v12 [approved by legal].md', '# Deck\n');
  put(long, 'src/請求書/住所の折り返し.ts', 'export const wrap = true;\n');
  put(long, 'src/חשבוניות/כתובת.ts', 'export const rtl = true;\n');
  put(long, 'a', 'a\n');
  repo('clients/northwind-industries-holdings/services/billing/packages/invoice-renderer-production', 'forty', { branch: 'release/2026.12.4-enterprise.17' });
  repo('benachrichtigungen', 'german', { branch: 'k' });
  repo('x', 'short', { branch: 'y' });
  repo('חשבוניות', 'hebrew', { branch: 'תיקון-יישור' });
  repo('請求書サービス', 'japanese', { branch: '修正/住所の折り返し' });
  repo('gone', 'japanese');
  repo('untitled', 'japanese');
  const many = repo('locales', 'many', { extra: (r) => { for (let i = 0; i < 1284; i++) put(r, `locales/generated/customer-notification-settings.${String(i).padStart(4, '0')}.json`, `{ "id": ${i} }\n`); } });
  for (let i = 0; i < 1284; i++) put(many, `locales/generated/customer-notification-settings.${String(i).padStart(4, '0')}.json`, `{ "id": ${i}, "renamed": true }\n`);

  const start = async (preset, cwd, label, extra) => {
    const s = await open(preset, cwd, label, 'worst', extra);
    await wait(500);
    return s;
  };
  await start('claude', LONG_DIR, TITLES.long, { model: 'opus', effort: 'high' });
  await start('claude', 'clients/northwind-industries-holdings/services/billing/packages/invoice-renderer-production', TITLES.unbroken.slice(0, 80));
  await start('claude', 'benachrichtigungen', 'Benachrichtigungseinstellungen zusammenführen');
  await start('claude', 'x', 'J');
  await start('claude', 'חשבוניות', TITLES.hebrew.slice(0, 80));
  await start('claude', '請求書サービス', TITLES.japanese);
  await start('claude', 'locales', TITLES.emoji.slice(0, 80));
  await start('claude', 'untitled', 'Untitled');
  await start('shell', LONG_DIR, 'j');
  // Its folder goes while it runs: a checkout somebody deleted.
  const gone = await start('claude', 'gone', 'Checkout that was deleted');
  await running(gone.uid);
  await wait(1500);
  rmSync(join(files, 'gone'), { recursive: true, force: true });

  // Ended ones, for History and Search.
  for (const label of [TITLES.long, TITLES.japanese, 'J', TITLES.unbroken.slice(0, 80)]) {
    const s = await start('shell', LONG_DIR, label);
    await running(s.uid);
    await call('POST', `/api/sessions/${s.uid}/terminate`);
  }
  // Notes, Spaces, notices, jobs.
  const note = (title, markdown) => call('PUT', `/api/notes/${randomUUID()}`, { baseRevision: 0, writeId: randomUUID(), title, markdown });
  await note(TITLES.long + ', and what bartholomew.fitzgerald@northwind-industries-holdings.example.com said about it on the call', `${LONG_URL}\n\n${DEEP}\n`);
  await note('', '');
  await note('J', 'k');
  await note(TITLES.japanese, '住所');
  await note(TITLES.hebrew, 'כתובת');
  const spaces = [];
  for (const [name, projects] of [['Benachrichtigungseinstellungssynchronisationsdienstkonfiguration', [LONG_DIR, 'benachrichtigungen']], ['x', ['x']], ['請求書サービスの改善と住所の折り返し', ['請求書サービス']], ['חשבוניות ללקוחות', ['חשבוניות']], ['Nothing in it yet', []]])
    spaces.push(await call('POST', '/api/spaces', { name: name.slice(0, 64), projects: projects.map((p) => join(files, p)) }).catch((e) => process.stderr.write(`space: ${e.message}\n`)));
  await call('POST', '/api/notices', { level: 'attention', text: `The nightly run of ${LONG_BRANCH} stopped at ${DEEP}: 1,284 of 1,284 snapshots differ. ${LONG_URL}` }).catch((e) => process.stderr.write(`notice: ${e.message}\n`));
  await call('POST', '/api/notices', { level: 'info', text: 'k' }).catch(() => {});
  await call('POST', '/api/notices', { level: 'info', text: 'הגיבוי הסתיים: 1,284 קבצים, 0 שגיאות.' }).catch(() => {});
  const job = await call('POST', '/api/jobs', { name: TITLES.long, action: { kind: 'launch', preset: 'claude', cwd: join(files, LONG_DIR), prompt: `${DEEP} ${LONG_URL}` }, trigger: { kind: 'cron', expr: '30 2 1,15 * 1-5', tz: 'America/Argentina/ComodRivadavia' } }).catch((e) => process.stderr.write(`job: ${e.message}\n`));
  if (job) await call('POST', `/api/jobs/${job.id}/pause`).catch(() => {});
  await call('POST', '/api/jobs', { name: 'J', action: { kind: 'launch', preset: 'claude', cwd: join(files, 'x'), prompt: 'k' }, trigger: { kind: 'manual' } }).catch((e) => process.stderr.write(`job: ${e.message}\n`));

  // The pull requests get the names a big team gives them.
  const state = JSON.parse(readFileSync(process.env.AH_GH_STATE, 'utf8'));
  const [a, b, c] = state.prs;
  a.title = 'Cache the users query for 30 seconds, drop it when a team changes, and measure what that saves for tenants with more than 1,284 members';
  a.author = { login: 'bartholomew-fitzgerald-northwind-industries' };
  a.statusCheckRollup = ['build-and-test (ubuntu-26.04, node 26, postgres 18, enterprise-tenant-fixtures)', 'Benachrichtigungseinstellungssynchronisation', 'e', ...Array.from({ length: 24 }, (_, i) => `integration / shard ${i + 1} of 24`)].map((name, i) => ({ name, status: 'COMPLETED', conclusion: i === 1 ? 'FAILURE' : 'SUCCESS' }));
  a.additions = 12840;
  a.deletions = 1284;
  b.title = '住所の折り返しを文節ごとに変更する';
  b.author = { login: 'j' };
  b.statusCheckRollup = [];
  c.title = 'k';
  writeFileSync(process.env.AH_GH_STATE, JSON.stringify(state, null, 2));
}
