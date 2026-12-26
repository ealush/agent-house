import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

// A Popover (web/ModelPicker.tsx) closes on a press outside its own element, and that press does nothing
// else (web/closingPress.ts). A menu, a dialog or anything else its body draws elsewhere on the page would
// count as outside: every press on it would only close the Popover. So what a Popover holds is all inside
// it: neither its body nor a component that body uses, however deep, may draw another layer.
// If one has to, tell onPressOutside's `inside` about it, then this test.
const LAYERS = /<(?:AhMenu|AhMenuView|Popover|Sheet|ActionSheet|PressMenu|dialog)\b|\b(?:createPortal|showModal|showPopover|useAhDialog|usePressMenu)\(/;

const texts = new Map<string, string>();
const read = (f: string) => texts.get(f) ?? texts.set(f, readFileSync(f, 'utf8')).get(f)!;
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['dist', 'node_modules'].includes(e.name) ? [] : files(join(dir, e.name))) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));

/** The lines from `at` to where its block ends: the next line no further in, when that closes it. */
function block(text: string, at: number): string {
  const lines = text.slice(text.lastIndexOf('\n', at) + 1).split('\n');
  const depth = (l: string) => l.search(/\S/);
  const end = lines.findIndex((l, i) => i > 0 && l.trim() !== '' && depth(l) <= depth(lines[0]));
  if (end < 0) return lines.join('\n');
  return lines.slice(0, /^\s*[)}\]/]/.test(lines[end]) ? end + 1 : end).join('\n');
}

type Found = { file: string; body: string };
/** What `name` is in this file, or in the one it's imported from, now or when it's needed (lazyPage). */
function source(name: string, file: string): Found[] {
  const text = read(file);
  const here = [...text.matchAll(new RegExp(`(?:function|const) ${name}\\b`, 'g'))].map((m) => block(text, m.index));
  const later = here.map((body) => /=> \w+\(\)\.then\(\(m\) => \(\{ default: m\.(\w+) \}\)\)/.exec(body)?.[1]).find(Boolean);
  if (later) return lazies(text, file).flatMap((f) => source(later, f));
  if (here.length) return here.map((body) => ({ file, body }));
  for (const m of text.matchAll(/^import (?:type )?\{([^}]*)\} from '(\.[^']+)';/gm)) {
    const is = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)).find((s) => (s[1] ?? s[0]) === name);
    const at = join(dirname(file), m[2]);
    if (is && existsSync(at)) return source(is[0], at);
  }
  return [];
}
const lazies = (text: string, file: string) => [...text.matchAll(/import\('(\.[^']+\.tsx)'\)/g)].map((m) => join(dirname(file), m[1]));

/** What the components of `file` are given as `name`, wherever one is used: a menu's lines handed down. */
const handed = (name: string, file: string): Found[] =>
  files('web').flatMap((user) => {
    const text = read(user);
    const theirs = [...text.matchAll(/^import \{([^}]*)\} from '(\.[^']+)';/gm)].filter((m) => join(dirname(user), m[2]) === file).flatMap((m) => m[1].split(',').map((n) => n.trim()));
    return theirs.flatMap((comp) =>
      [...text.matchAll(new RegExp(`<${comp}\\b`, 'g'))].flatMap((m) => {
        const el = block(text, m.index);
        return [...el.matchAll(new RegExp(`\\s${name}=\\{(\\w+)?`, 'g'))].flatMap((g) => [{ file: user, body: block(el, g.index + 1) }, ...(g[1] ? source(g[1], user) : [])]);
      }),
    );
  });

/** Every layer drawn from `body`, by way of the components it uses and the lines it's handed. */
function layers(body: string, file: string, way: string, seen: Set<string>): string[] {
  const found = LAYERS.exec(body);
  const out = found ? [`${way}: ${found[0]}`] : [];
  const follow = (name: string, to: Found[]) => {
    for (const next of to) {
      const key = `${next.file}:${next.body}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(...layers(next.body, next.file, `${way} → ${name}`, seen));
    }
  };
  // One out of a package isn't ours to read.
  for (const m of body.matchAll(/<([A-Z]\w*)\b/g)) follow(m[1], source(m[1], file));
  // {lines(close)}, or a body that is only {lines}: written elsewhere in the file, or handed in.
  for (const [, name] of [...body.matchAll(/\{(\w+)\(close\)\}/g), ...body.matchAll(/^\s*\{(\w+)\}\s*$/g)]) {
    const own = source(name, file);
    const to = own.length ? own : handed(name, file);
    if (!to.length) out.push(`${way}: can’t find what ${name} draws`);
    follow(name, to);
  }
  return out;
}

/** What is between a Popover's tags: past its own label, whose braces are closed where its first tag ends. */
function content(jsx: string): string {
  let deep = 0;
  for (let i = 0; i < jsx.length; i++) {
    if (jsx[i] === '{') deep++;
    else if (jsx[i] === '}') deep--;
    else if (jsx[i] === '>' && !deep) return jsx.slice(i + 1, -'</Popover>'.length);
  }
  return jsx;
}

/** The Popovers of a file that are ModelPicker's: what is between the tags. */
const popovers = (file: string, text = read(file)) =>
  /import \{[^}]*\bPopover\b[^}]*\} from '[^']*ModelPicker\.tsx'/.test(text)
    ? [...text.matchAll(/<Popover\b[\s\S]*?<\/Popover>/g)].map((m) => ({ line: text.slice(0, m.index).split('\n').length, body: content(m[0]) }))
    : [];

test('a Popover holds nothing drawn outside it: a press there would only close it', () => {
  const all = files('web').flatMap((file) => popovers(file).map((p) => ({ file, ...p })));
  assert.ok(all.length >= 15, `the Popovers are found: ${all.length}`);
  assert.deepEqual(all.flatMap((p) => layers(p.body, p.file, `${relative('web', p.file)}:${p.line}`, new Set())), []);
});

test('and that is read through what it holds: a component, one loaded later, lines handed over', () => {
  const reach = (file: string, line: RegExp) => {
    const seen = new Set<string>();
    for (const p of popovers(file)) if (line.test(p.body)) layers(p.body, file, '', seen);
    return [...seen].join('\n');
  };
  assert.match(reach('web/Branch.tsx', /BranchMenu/), /branch-picker/, 'loaded later');
  assert.match(reach('web/review/Layer.tsx', /\{more\}/), /secondaryItems/, 'lines written elsewhere in the file');
  assert.match(reach('web/review/ReviewPage.tsx', /stackItems/), /menuitem/);
  assert.match(reach('web/review/Layer.tsx', /\{more\}/), /layerItems = /, 'and those its page hands it');
  assert.equal(layers('<AhMenu label="x" />', 'web/Files.tsx', 'here', new Set())[0], 'here: <AhMenu');
});
