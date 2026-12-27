// What a command does, for whoever may say yes in the owner's place (supervision.ts): what can't be undone, reaches others,
// changes the machine or decides what runs next is the owner's; so is what can't be read. Judged by what it does: words are
// put together as the shell would (shell.ts), wrappers taken off, what is handed to a shell inside is read as well, and what
// is downloaded is followed to whatever runs it. Only read, never run: what a script, a Makefile or a package does by itself
// isn't seen (SECURITY.md). Pure, and bounded: past STEPS or CHARS it's too long to be told.

import { posix } from 'node:path';
import { parse, ROW, Unread, type Command, type Script, type Word } from './shell.ts';
import { NO_PLACES, type Places } from './trunk.ts';

export type Deed =
  | 'pipe_to_shell' | 'unread' | 'as_root' | 'destructive_rm' | 'destructive_find' | 'git_clean_force' | 'discards_work' | 'publishes' | 'remote_delete' | 'infra_change'
  | 'sql_destructive' | 'migrates' | 'settings_write' | 'shows_secrets' | 'machine_software' | 'fetches_and_runs' | 'services' | 'ends_by_name' | 'answers_another' | 'opens_the_machine' | 'agent_unasked' | 'too_long';

class Yours extends Error {
  readonly deed: Deed;
  constructor(deed: Deed) {
    super(deed);
    this.deed = deed;
  }
}
const yours = (deed: Deed): never => {
  throw new Yours(deed);
};

/** In a word: what can't be told, and what a program of this machine answers. */
const NIL = '\0';
const DIM = '\x01';
const HAS_NIL = /[\0\x01]/;
const STEPS = 60_000;
const CHARS = 600_000;

/** What flows out of a command. `got`: from elsewhere. `dark`: made unreadable, or from what isn't told. `inside`: names of files of the project. */
type Feed = { got: boolean; dark: boolean; text: string | null; inside: boolean; byName: boolean };
const NONE: Feed = { got: false, dark: false, text: null, inside: false, byName: false };
/** A word as the shell would hand it on. `many`: it may stand for any number of files. `feed`: `<( )`. */
type Said = { text: string; got?: boolean; wild?: boolean; many?: boolean; feed?: Feed; byName?: boolean };
/** `given`: the words a script here was started with (`$1`, `$@`). */
type Ctx = { at: string; vars: Map<string, Said>; given?: Said[] };
const NOWHERE = '/.session';

const set = (words: string) => new Set(words.split(/\s+/));
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

const SHELLS = set('sh bash zsh dash ksh ash fish mksh busybox rbash');
/** Interpreters: the options whose word is code. */
const CODE: Record<string, RegExp> = {
  python: /^-[a-zA-Z]*c$/, node: /^(?:-e|-p|-pe|--eval|--print)$/, bun: /^(?:-e|--eval|-p|--print)$/, deno: /^(?:-e|--eval)$/, tsx: /^(?:-e|--eval|-p|--print)$/, 'ts-node': /^(?:-e|--eval|-p|-pe)$/, perl: /^-[a-zA-Z0-9.]*[eE]$/, ruby: /^-[a-zA-Z]*e$/, php: /^-[rBRE]$/,
  osascript: /^-e$/, lua: /^-e$/, luajit: /^-e$/, Rscript: /^-e$/, awk: /^(?!)$/, tclsh: /^(?!)$/, expect: /^-c$/, elixir: /^-e$/, julia: /^-[eE]$/, swift: /^-e$/,
};
const lang = (name: string): string | null => (/^python[\d.]*$|^pypy3?$|^uvpython$/.test(name) ? 'python' : name === 'nodejs' ? 'node' : /^(?:g|m|n)awk$/.test(name) ? 'awk' : /^(?:perl|ruby|php|lua)[\d.]+$/.test(name) ? name.replace(/[\d.]+$/, '') : Object.hasOwn(CODE, name) ? name : null);

/** What runs what follows it: the options whose value is the next word, and how many words of its own stand before the command. */
const WRAPS: Record<string, [valued: Set<string>, own?: number]> = {
  env: [set('-u --unset -C --chdir')], nohup: [set('')], time: [set('-o -f')], nice: [set('-n')], ionice: [set('-c -n -p')], timeout: [set('-k --kill-after -s --signal'), 1], gtimeout: [set('-k -s'), 1], setsid: [set('')], stdbuf: [set('-i -o -e')], command: [set('')],
  builtin: [set('')], exec: [set('-a')], caffeinate: [set('-t -w')], chrt: [set(''), 1], taskset: [set(''), 1], unbuffer: [set('')], strace: [set('-e -o -p -s')], ltrace: [set('-e -o')], valgrind: [set('')], 'xvfb-run': [set('-s -n')], 'dbus-run-session': [set('')], 'run-parts': [set('')],
  'with-contenv': [set('')], dotenv: [set('-e -f -p')], 'dotenv-cli': [set('-e')], 'cross-env': [set('')], 'env-cmd': [set('-f')], direnv: [set(''), 2], doppler: [set('-p -c'), 1], op: [set('--env-file'), 1], proxychains4: [set('-f')], torsocks: [set('')], flock: [set('-w -E'), 1], 'aws-vault': [set(''), 2], then: [set('')], coproc: [set('')],
  poetry: [set(''), 1], pipenv: [set(''), 1], bundle: [set(''), 1], hatch: [set('-e'), 1], rye: [set(''), 1], uv: [set('--with --python -p --env-file --extra --group --directory --project'), 1], mise: [set('-C -E'), 1], asdf: [set(''), 2], fnm: [set('--using'), 1], nvm: [set(''), 2], rbenv: [set(''), 1], pyenv: [set(''), 1], conda: [set('-n -p'), 1],
};
/** Those of them that only run a command by a word of their own: anything else they do is judged as itself. */
const BY_WORD: Record<string, RegExp> = { poetry: /^run$/, pipenv: /^run$/, bundle: /^exec$/, hatch: /^run$/, rye: /^run$/, uv: /^run$/, mise: /^(?:exec|x)$/, asdf: /^exec$/, fnm: /^exec$/, nvm: /^(?:exec|run)$/, rbenv: /^exec$/, pyenv: /^exec$/, conda: /^run$/, doppler: /^run$/, op: /^run$/, direnv: /^exec$/, 'aws-vault': /^exec$/ };

/** Fetch a program the project may not have, and run it. */
const FETCHES = /^(?:uvx|bunx|pipx run|(?:pnpm|yarn) dlx|(?:npm|pnpm|yarn|bun) create|npm init(?! -)|bun x|uv tool run|nix run|nix-shell|cargo binstall|go run \S+@|deno run (?:\S+ )*?(?:https?|npm|jsr):)/;

/** Whatever isn't on its list of reading is the owner's: options with a value, and how a call begins that only looks. */
const LOOKS: Record<string, [Deed, Set<string>, RegExp]> = {
  kubectl: ['infra_change', set('-n --namespace --context --kubeconfig -l --selector -f --filename -o --output --cluster --user -c --container --tail --since -k'), /^(?:get|describe|logs|top|explain|version|cluster-info|config (?:view|current-context|get-contexts|get-clusters)|api-resources|api-versions|diff|port-forward|auth can-i|wait|events|kustomize|exec|proxy|completion|rollout (?:status|history)|help)\b/],
  helm: ['infra_change', set('-n --namespace --kube-context --kubeconfig -f --values --set --version'), /^(?:list|ls|status|template|lint|show|get|history|search|version|repo (?:list|add|update)|dependency|dep|env|diff|pull|package|create|help|plugin list)\b/],
  terraform: ['infra_change', set(''), /^(?:init|plan|validate|fmt|show|output|version|graph|providers|console|get|state (?:list|show|pull)|workspace (?:list|show|select)|help)\b/],
  pulumi: ['infra_change', set('-s --stack -C --cwd'), /^(?:preview|stack (?:ls|output|select)|version|whoami|logs|about|config get|help)\b/],
  aws: ['infra_change', set('--profile --region --output --query --endpoint-url'), /^(?:help|sts get-caller-identity|configure (?:list|get)|s3 (?:ls|presign)|logs tail|[a-z0-9-]+ (?:describe|list|get|head|batch-get|query|scan|lookup|search|filter|wait|validate|estimate|help)(?![a-z]))/],
  gcloud: ['infra_change', set('--project --format --account --filter --zone --region --configuration'), /^(?:info|version|help|topic|(?:[a-z0-9-]+ ){1,3}(?:list|describe|get-value|get-iam-policy|read|tail)\b)/],
  az: ['infra_change', set('-g --resource-group -n --name -o --output --query --subscription'), /^(?:version|find|help|(?:[a-z0-9-]+ ){1,3}(?:list|show)\b)/],
  gsutil: ['infra_change', set('-o -h'), /^(?:ls|cat|stat|du|version|help|hash)\b/],
  rclone: ['remote_delete', set('--config'), /^(?:ls\w*|size|check|about|cat|version|listremotes|config show|tree|md5sum|copy|copyto|help)\b/],
  doctl: ['infra_change', set('--context -t'), /(?:^| )(?:list|get|version|help)\b/], hcloud: ['infra_change', set('--context'), /(?:^| )(?:list|describe|version|help)\b/], eksctl: ['infra_change', set(''), /^(?:get|version|info|help)\b/], openstack: ['infra_change', set(''), /(?:^| )(?:list|show|help)\b/],
  argocd: ['infra_change', set(''), /^(?:version|app (?:list|get|diff|logs|history))\b/], flux: ['infra_change', set('-n'), /^(?:get|check|logs|version|tree|diff)\b/], cdk: ['infra_change', set('--profile --app -a -c'), /^(?:synth|synthesize|diff|ls|list|doctor|docs|version)\b/], sam: ['infra_change', set(''), /^(?:build|validate|local|logs|init)\b/],
  serverless: ['infra_change', set('--stage -s --region'), /^(?:offline|package|print|info|logs|help)\b/], 'ansible-playbook': ['infra_change', set('-i'), /(?!)/], ansible: ['infra_change', set('-i'), /(?!)/], nomad: ['infra_change', set(''), /^(?:status|version|job (?:status|plan|validate))\b/],
  wrangler: ['infra_change', set('-c --config -e --env'), /^(?:dev|types|tail|whoami|init|docs|check|help|(?:versions|deployments|kv namespace|r2 bucket|d1|queues|secret|pages project|pages deployment) list|pages dev)\b/], vercel: ['infra_change', set('--cwd -t --token --scope -S'), /^(?:ls|list|inspect|logs|whoami|dev|build|env (?:ls|pull)|project ls|help)\b/],
  netlify: ['infra_change', set('--filter'), /^(?:dev|build|status|open|link|logs|env:(?:list|get)|sites:list|help)\b/], flyctl: ['infra_change', set('-a --app -c --config'), /^(?:status|logs|version|ps|releases|info|help|platform|config (?:show|validate)|auth whoami|(?:apps|machines?|volumes|secrets|ips|regions) (?:list|status))\b/],
  heroku: ['infra_change', set('-a --app -r --remote'), /^(?:logs|ps|apps|info|releases|status|config|version|help|auth:whoami|pg(?::(?:info|ps))?)(?:$| )/], railway: ['infra_change', set('-s -e'), /^(?:status|logs|list|whoami|variables|open|help)\b/], firebase: ['infra_change', set('-P --project --config'), /^(?:emulators:\w+|serve|projects:list|apps:list|functions:log|help|use$)/],
  apt: ['machine_software', set('-o -t'), /^(?:list|search|show|policy|depends|rdepends|madison|changelog|download)\b/], brew: ['machine_software', set(''), /^(?:list|ls|search|info|outdated|deps|uses|leaves|config|doctor|cat|home|desc|formulae|casks|services(?: list| info \S+)?$)/], dnf: ['machine_software', set('-C'), /^(?:list|search|info|repoquery|provides|check-update|repolist|history list)\b/],
  zypper: ['machine_software', set(''), /^(?:search|se|info|if|list-updates|lu|repos|lr)\b/], apk: ['machine_software', set(''), /^(?:info|search|list|policy)\b/], snap: ['machine_software', set(''), /^(?:list|find|info|version)\b/], flatpak: ['machine_software', set(''), /^(?:list|search|info|remotes|remote-ls|ps|history)\b/], port: ['machine_software', set(''), /^(?:list|search|info|installed|outdated|contents)\b/],
  choco: ['machine_software', set(''), /^(?:list|search|info|outdated)\b/], winget: ['machine_software', set(''), /^(?:list|search|show)\b/], scoop: ['machine_software', set(''), /^(?:list|search|info|status)\b/], rustup: ['machine_software', set(''), /^(?:show|which|doc|check|run|(?:target|component|toolchain|override) list)\b/],
  systemctl: ['services', set('-n --lines -t --type -o --output -p --property -H'), /^(?:status|show|cat|is-active|is-enabled|is-failed|list-[a-z-]+|get-default|show-environment|help)\b/], launchctl: ['services', set(''), /^(?:list|print|print-disabled|blame|help|version|managername|manageruid)\b/], supervisorctl: ['services', set('-c'), /^(?:status|tail|avail|version|pid)\b/],
  ngrok: ['opens_the_machine', set(''), /^(?:version|help|config check)\b/], cloudflared: ['opens_the_machine', set('--config'), /^(?:version|help|tunnel (?:list|info))\b/],
  'rc-service': ['services', set(''), /^(?:-l|\S+ status)\b/], pm2: ['services', set(''), /^(?:ls|list|status|logs|show|describe|monit|info|jlist|prettylist)\b/], loginctl: ['services', set(''), /^(?:list-[a-z]+|show-[a-z]+|[a-z]+-status)\b/], tailscale: ['services', set(''), /^(?:status|ip|ping|netcheck|version|whois|(?:serve|funnel) status|help)\b/],
};
for (const [as, of] of [['oc', 'kubectl'], ['tofu', 'terraform'], ['apt-get', 'apt'], ['yum', 'dnf'], ['fly', 'flyctl'], ['sls', 'serverless'], ['now', 'vercel']] as const) LOOKS[as] = LOOKS[of]!;

/** Only these are the owner's, of tools that mostly do routine work: words in their order, "|" between two that count alike. */
const DOES: Record<string, Array<[Deed, string]>> = {
  npm: [['publishes', 'publish|unpublish|deprecate|stage'], ['publishes', 'dist-tag|owner|access|hook|team|org add|rm|remove|set|grant|revoke|public|create|update|destroy'], ['shows_secrets', 'token'], ['settings_write', 'login|adduser|logout|add-user'], ['settings_write', 'config|c set|delete|edit|fix'], ['settings_write', 'set'], ['publishes', 'npm publish'], ['publishes', 'npm tag'], ['machine_software', 'global add|remove|upgrade'], ['machine_software', 'self-update|env|setup']],
  cargo: [['publishes', 'publish|yank|owner'], ['settings_write', 'login|logout'], ['machine_software', 'install|uninstall']], gem: [['publishes', 'push|yank|owner'], ['machine_software', 'install|uninstall|update|cleanup'], ['settings_write', 'signin']], twine: [['publishes', 'upload|register']], uv: [['publishes', 'publish'], ['machine_software', 'tool|python|self install|uninstall|upgrade|update']],
  poetry: [['publishes', 'publish'], ['machine_software', 'self'], ['settings_write', 'config']], hatch: [['publishes', 'publish']], flit: [['publishes', 'publish']], maturin: [['publishes', 'publish|upload']], pdm: [['publishes', 'publish']], mvn: [['publishes', 'deploy|deploy:deploy|release:perform']], dotnet: [['publishes', 'nuget push|delete'], ['machine_software', 'tool install']], nuget: [['publishes', 'push|delete']],
  pod: [['publishes', 'trunk push|delete|deprecate']], dart: [['publishes', 'pub publish']], flutter: [['publishes', 'pub publish'], ['machine_software', 'upgrade|downgrade']], mix: [['publishes', 'hex.publish|hex.retire'], ['migrates', 'ecto.migrate|ecto.rollback|ecto.reset|ecto.drop']], vsce: [['publishes', 'publish|unpublish']], ovsx: [['publishes', 'publish']], lerna: [['publishes', 'publish']], changeset: [['publishes', 'publish']],
  jsr: [['publishes', 'publish']], deno: [['publishes', 'publish'], ['infra_change', 'deploy'], ['machine_software', 'install|upgrade|uninstall']], goreleaser: [['publishes', 'release']], gradle: [['publishes', 'publish|publishToMavenLocal|publishPlugins|uploadArchives']], pipx: [['machine_software', 'install|uninstall|upgrade|upgrade-all|inject|ensurepath|reinstall|install-all']],
  docker: [['publishes', 'push'], ['publishes', 'image|manifest|compose|plugin push'], ['remote_delete', 'volume rm|remove|prune'], ['remote_delete', 'system|image|container|network prune'], ['infra_change', 'stack|swarm|service|node|context|secret|config rm|remove|deploy|update|create|scale|init|join|leave|rollback|promote|demote'], ['settings_write', 'login|logout']],
  gh: [['remote_delete', 'repo delete|archive|rename'], ['publishes', 'repo create|edit|deploy-key|unarchive|set-default'], ['publishes', 'release create|edit|upload'], ['remote_delete', 'release|gist|issue|run|cache|label|project|codespace|variable|secret|ssh-key|gpg-key|org delete|delete-asset|remove|item-delete|field-delete'], ['remote_delete', 'project close'], ['settings_write', 'secret|variable|ssh-key|gpg-key set|add'], ['publishes', 'gist create|edit'], ['remote_delete', 'issue transfer'], ['infra_change', 'workflow run|enable|disable'], ['settings_write', 'auth login|logout|refresh|setup-git|switch'], ['shows_secrets', 'auth token'], ['fetches_and_runs', 'extension|ext install|upgrade|exec'], ['settings_write', 'alias|config set|import|delete'], ['publishes', 'ruleset|attestation']],
  glab: [['remote_delete', 'repo|project|release|mr|issue|label|variable|ssh-key|snippet|schedule|cluster delete|archive|transfer'], ['publishes', 'repo|project|release|snippet create|upload|update'], ['settings_write', 'variable|ssh-key|alias|config set|add|update'], ['infra_change', 'ci|pipeline run|trigger'], ['settings_write', 'auth']],
  prisma: [['migrates', 'migrate dev|deploy|reset|resolve'], ['migrates', 'db push|execute|seed']], rails: [['migrates', 'db:*|destroy']], rake: [['migrates', 'db:*']], knex: [['migrates', 'migrate:*|seed:run']], sequelize: [['migrates', 'db:*']], typeorm: [['migrates', 'migration:run|migration:revert|schema:sync|schema:drop']], 'drizzle-kit': [['migrates', 'push|migrate|drop']], alembic: [['migrates', 'upgrade|downgrade|stamp']],
  flyway: [['migrates', 'migrate|clean|undo|repair|baseline']], liquibase: [['migrates', 'update|rollback|drop-all|dropAll|update-*|rollback-*']], dbmate: [['migrates', 'up|down|migrate|rollback|drop|load']], sqlx: [['migrates', 'migrate run|revert'], ['migrates', 'database|db drop|reset|setup']], diesel: [['migrates', 'migration run|revert|redo'], ['migrates', 'database|db reset|setup|drop']], artisan: [['migrates', 'migrate|migrate:*|db:*']], 'django-admin': [['migrates', 'migrate|flush|sqlflush|loaddata']],
  supabase: [['migrates', 'db push|reset'], ['migrates', 'migration up|down|repair|squash'], ['infra_change', 'functions|projects|secrets|branches deploy|delete|create|set|unset'], ['settings_write', 'login']], goose: [['migrates', 'up|down|reset|redo|up-to|down-to|up-by-one']], migrate: [['migrates', 'up|down|drop|force|goto']], turso: [['remote_delete', 'db|group destroy']], hasura: [['migrates', 'migrate|metadata|seed apply|delete|clear']],
  zfs: [['remote_delete', 'destroy|rollback']], zpool: [['remote_delete', 'destroy|labelclear']], btrfs: [['remote_delete', 'subvolume|sub delete|del']], restic: [['remote_delete', 'forget|prune|rewrite']], borg: [['remote_delete', 'delete|prune|recreate']], diskutil: [['remote_delete', 'eraseDisk|eraseVolume|partitionDisk|apfs|secureErase|zeroDisk|reformat']],
  nats: [['remote_delete', 'stream|kv|consumer rm|del|purge|delete']], mc: [['remote_delete', 'rm|rb']], s3cmd: [['remote_delete', 'del|rm|rb|sync']], vault: [['remote_delete', 'kv|secrets|auth|policy delete|destroy|disable|put'], ['remote_delete', 'delete|write'], ['shows_secrets', 'read']], hg: [['discards_work', 'revert|purge|strip|rollback']], svn: [['discards_work', 'revert|cleanup'], ['remote_delete', 'delete|rm']], jj: [['discards_work', 'restore|abandon']],
  claude: [['settings_write', 'mcp add|add-json|remove|add-from-claude-desktop|reset-project-choices'], ['settings_write', 'config set|add|remove'], ['settings_write', 'plugin|plugins'], ['machine_software', 'update|install|migrate-installer|upgrade'], ['shows_secrets', 'setup-token']], codex: [['settings_write', 'mcp add|remove|login|logout'], ['settings_write', 'login|logout|features'], ['machine_software', 'update']], gemini: [['settings_write', 'mcp|extensions add|remove|install|uninstall|link']],
  cursor: [['settings_write', 'mcp']], opencode: [['settings_write', 'auth|mcp'], ['machine_software', 'upgrade|uninstall']], ah: [['settings_write', 'auth|hooks|config|token|device|passkey|service'], ['answers_another', 'approve|answer|choose'], ['ends_by_name', 'kill'], ['services', 'restart|stop|update|serve|start']], mise: [['machine_software', 'self-update|implode|upgrade|up|plugins|plugin'], ['settings_write', 'trust|settings|activate-global']], direnv: [['settings_write', 'allow|permit|grant']], corepack: [['machine_software', 'enable|disable|use|prepare|install|up']],
  playwright: [['machine_software', 'install|install-deps|uninstall']], cypress: [['machine_software', 'install']], nvm: [['machine_software', 'install|uninstall|alias']], fnm: [['machine_software', 'install|uninstall|default']], asdf: [['machine_software', 'install|uninstall|global|plugin|update|reshim']], pyenv: [['machine_software', 'install|uninstall|global']], rbenv: [['machine_software', 'install|uninstall|global']], go: [['machine_software', 'install']], nix: [['machine_software', 'profile'], ['machine_software', 'upgrade-nix|store']],
  xcrun: [['publishes', 'altool|notarytool|stapler'], ['shows_secrets', 'security']], 'xcode-select': [['machine_software', '--install|--switch|-s|--reset|-r']], make: [['machine_software', 'install|uninstall'], ['publishes', 'publish|release|deploy']], pmset: [['settings_write', 'sleepnow|displaysleepnow']], op: [['shows_secrets', 'read|item|document|inject']], pass: [['shows_secrets', 'show|insert|rm|generate']], security: [['shows_secrets', 'find-*|dump-keychain|export|delete-*|add-*|import|unlock-keychain|set-*']],
};
for (const [as, of] of [['pnpm', 'npm'], ['yarn', 'npm'], ['bun', 'npm'], ['podman', 'docker'], ['nerdctl', 'docker'], ['gradlew', 'gradle'], ['gmake', 'make'], ['ninja', 'make'], ['mvnw', 'mvn'], ['sequelize-cli', 'sequelize'], ['cursor-agent', 'cursor'], ['manage.py', 'django-admin'], ['agy', 'gemini']] as const) DOES[as] = DOES[of]!;

/** The owner's, whatever follows. */
const ALWAYS: Record<string, Deed> = {
  ttyd: 'opens_the_machine', tmate: 'opens_the_machine',
  sudo: 'as_root', doas: 'as_root', run0: 'as_root', pkexec: 'as_root', su: 'as_root', runuser: 'as_root', gosu: 'as_root', 'semantic-release': 'publishes', 'release-it': 'publishes', np: 'publishes', dropdb: 'sql_destructive', dropuser: 'sql_destructive', mysqladmin: 'sql_destructive', pg_resetwal: 'sql_destructive', lvremove: 'remote_delete', vgremove: 'remote_delete', wipefs: 'remote_delete',
  pkill: 'ends_by_name', killall: 'ends_by_name', killall5: 'ends_by_name', skill: 'ends_by_name', 'systemd-run': 'services', service: 'services', initctl: 'services', 'ssh-copy-id': 'settings_write', chsh: 'settings_write', passwd: 'settings_write', visudo: 'settings_write', useradd: 'settings_write', usermod: 'settings_write', userdel: 'settings_write', groupadd: 'settings_write', gpasswd: 'settings_write', chpasswd: 'settings_write', dscl: 'settings_write', 'update-alternatives': 'machine_software',
  iptables: 'settings_write', ip6tables: 'settings_write', nft: 'settings_write', ufw: 'settings_write', 'firewall-cmd': 'settings_write', at: 'settings_write', batch: 'settings_write', certbot: 'settings_write', installer: 'machine_software', pvremove: 'remote_delete', iex: 'pipe_to_shell', 'invoke-expression': 'pipe_to_shell', 'start-service': 'services', 'stop-service': 'services', 'restart-service': 'services', swaks: 'publishes', sendmail: 'publishes',
};

/** In your home: what decides what runs, who gets in, and what an agent may do. */
const HOME = /^(?:\.(?:bash\w*|z(?:sh\w*|profile|login|logout)|profile|login|cshrc|tcshrc|kshrc|inputrc|gitconfig|gitattributes|npmrc|yarnrc|pnpmrc|netrc|pypirc|pgpass|git-credentials|vimrc|tmux|curlrc|wgetrc|xinitrc|xprofile|xsession\w*|pam_environment|envrc|mcp|claude\.json|condarc|gemrc|irbrc|pryrc|lldbinit|gdbinit|mise|tool-versions|ssh|gnupg|aws|kube|docker|config|codex|gemini|cursor|copilot|grok|qwen|kimi|factory|oh-my-zsh)(?=$|[/._])|\.cargo\/(?:config|credentials|env|bin)|\.local\/(?:bin|state\/ah|share\/(?:systemd|applications|ah|keyrings))|bin\/|Library\/(?:LaunchAgents|Preferences|Keychains))/;
const HOME_AGENT = /^\.claude(?:$|\/(?!projects\/|todos\/|plans\/|file-history\/|shell-snapshots\/|debug\/))/;
/** The same in any project. */
const ANYWHERE = /(?:^|\/)(?:\.claude\/(?:settings[^/]*\.json|hooks(?:\/|$))|\.mcp\.json$|\.codex\/(?:config|hooks|rules)|\.gemini\/settings|\.cursor\/(?:mcp|hooks|cli)|\.git\/(?:hooks|config|modules\/.*\/(?:hooks|config)|info\/attributes))/;
const SYSTEM = /^\/(?:private\/)?(?:etc|usr|bin|sbin|lib\w*|opt|boot|System|Library|Applications|var\/(?:spool|lib|db)|proc|sys|dev\/(?!null$|std(?:in|out|err)$|tty$|fd\/|shm\/|zero$|full$))(?:\/|$|(?<=\/))/;
/** What nobody but you should read out. */
const SECRET = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:_\w+)?|[^/]*(?:priv|key)[^/]*\.pem|[^/]+\.(?:p8|p12|pfx|key|keystore|jks|kdbx)|\.netrc|\.pgpass|\.git-credentials|\.aws\/credentials|\.claude\/\.credentials\.json|\.codex\/auth\.json|\.config\/gh\/hosts\.yml|\.gnupg\/.*|\.kube\/config|\.docker\/config\.json|shadow|gshadow|environ)$/;
/** A folder of such, or a pattern in one; what's public in it may be read. */
const SECRETS = /(?:^|\/)\.(?:ssh|gnupg|aws|password-store)(?:$|\/(?=[^/]*[*?[\0\x01])(?![^/]*\.pub$)[^/]*$)/;
const READERS = set('cat less more head tail bat tac nl base64 base32 xxd od hexdump strings grep egrep fgrep rg sed awk gawk cut sort uniq cp scp rsync tar bsdtar gtar zip 7z ditto openssl curl jq yq pbcopy wl-copy xclip nc dd diff paste fold rev tee mv Get-Content');

const LOOPBACK = /^(?:https?:\/\/)?(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(?::[\d\0\x01]+)?(?:\/|$)/;
const SQL = /\b(?:drop\s+(?:table|database|schema|user|role|index|view|column|owned)|truncate\b|alter\s+(?:table|user|role|database)|grant\s|revoke\s|create\s+(?:user|role)|reassign\s+owned)|\bdelete\s+from\s+[\w."`]+\s*(?:;|$|["'])|\bupdate\s+[\w."`]+\s+set\b(?![^;]*\bwhere\b)|dropDatabase|\.drop\(|\.(?:deleteMany|remove|updateMany)\(\s*(?:\{\s*\})?\s*[,)]/i;
const DB = /^(?:psql|mysql|mariadb|sqlite3?|duckdb|mongosh|mongo|clickhouse(?:-client)?|cockroach|sqlcmd|usql|pgcli|mycli|litecli|cqlsh|influx)$/;
const WRITES_SQL = /\b(?:insert|update|delete|drop|alter|create|replace|vacuum|reindex|attach)\b/i;

/** In code: a call that runs a command, up to what it's given. */
const RUNNERS = String.raw`(?:\b(?:system|popen|exec(?:Sync|File|FileSync|v[pe]*|l[pe]*)?|spawn(?:Sync|v[pe]*|l[pe]*)?|check_output|check_call|getoutput|getstatusoutput|create_subprocess_(?:exec|shell)|shell_exec|passthru|proc_open|Popen|execute|Command\.new|subprocess\.(?:run|call)|qx)|(?<=subprocess[\s\S]{0,2000})\b(?:run|call))`;
const RUN_OPENS = new RegExp(`(?:${RUNNERS}\\s*[({]?\\s*[[(]?|do shell script|\\bqx|\\$)\\s*$`);
const RUN_CALL = new RegExp(`${RUNNERS}\\s*\\(\\s*\\[?([^()\\n]{0,200})`, 'g');
const EVALS = /\.(?:then|map|forEach)\(\s*(?:eval|exec|Function)\b|(?<!\.)\b(?:exec|eval|Function|compile|loadstring)\s*[(\s]|\b(?:instance_eval|class_eval|runInThisContext|runInNewContext)\b/;
const ONLINE = /urlopen|requests\.|urllib|httpx|\bfetch\s*\(|https?:\/\/|https?\.get|LWP|Net::HTTP|open-uri|curl_exec|file_get_contents\s*\(\s*['"]http/;
/** Perl's `unlink glob` as well: one file by its name is no more than `rm` of it, all that a pattern finds is. */
const REMOVERS = String.raw`\b(?:unlink[(\s]+glob|rmtree|rmSync|rimraf\w*|rm_rf|rm_r|remove_entry_secure|remove_tree|emptyDir\w*|removeSync|remove_dir_all|removeDirectory|fs(?:p|\.promises)?\.rm|rmdirSync)\s*[(\s]`;
const REMOVES = new RegExp(REMOVERS);
const REMOVE_CALL = new RegExp(`${REMOVERS}\\s*([^()\\n]{0,200})`, 'g');
const REMOVE_OPENS = new RegExp(`${REMOVERS}[^'"\`;\\n]{0,80}$`);
const WRITES = /write|append|open\s*\([^)]*['"][rwa]*[wa+]|unlink|rename|copy|remove|rmSync|chmod|symlink|dump\s*\(|replace\s*\(|save|touch|File\.new|>/i;

/** All of the environment said, not one name of it, nor handed on to what it starts. */
const ENVIRON = String.raw`(?:process\.env\b(?!\s*(?:\?\.|\.|\[))|os\.environ\b(?!\s*(?:\.(?!items|copy|values|_)|\[))|\bENV\.(?:to_h|each|inspect|map|sort)|%ENV\b|\bENVIRON\b(?!\s*\[))`;
const SAYS_ENV = new RegExp(`(?:\\b(?:print|pprint|pp|puts|p|console\\.\\w+|write|writeFileSync|stringify|dumps|inspect)\\b)[^;\\n]{0,80}?(?<!\\benv\\s{0,3}[:=]\\s{0,3}(?:dict\\(|\\{)?\\s{0,3}(?:\\.\\.\\.)?)${ENVIRON}|^\\s*(?:Object\\.\\w+\\(|\\(?\\{\\s*\\.\\.\\.)?\\s*${ENVIRON}[\\s)}]*$|(?:entries|values|items|in|of)\\s*\\(?\\s*${ENVIRON}[\\s\\S]{0,300}\\b(?:print|puts|console\\.|write)`);
/** In what's taken away by code: your home, by whatever name. */
const HOMELY = /\bhomedir\b|\bPath\.home\b|\bDir\.home\b|\bexpanduser\b|\bHOME\b/;
const REMOVED = new RegExp(`${REMOVERS}([^;\\n]{0,200})`, 'g');

/** Quoted words of a piece of code, each with where it begins, in one pass. */
function strings(code: string): Array<{ text: string; at: number; end: number }> {
  const all: Array<{ text: string; at: number; end: number }> = [];
  const lone: Record<string, number> = { "'": code.lastIndexOf("'"), '"': code.lastIndexOf('"'), '`': code.lastIndexOf('`') };
  const threes: Record<string, number> = { "'": code.lastIndexOf("'''"), '"': code.lastIndexOf('"""') };
  for (let at = 0; at < code.length; at++) {
    const q = code[at]!;
    if ((q !== "'" && q !== '"' && q !== '`') || at >= lone[q]!) continue;
    const three = q !== '`' && code.startsWith(q.repeat(3), at) && threes[q]! >= at + 3;
    let to = at + (three ? 3 : 1);
    let text = '';
    for (; to < code.length && (three ? !code.startsWith(q.repeat(3), to) : code[to] !== q); to++) text += code[to] === '\\' ? (code[++to] === 'n' ? '\n' : (code[to] ?? '')) : code[to];
    if (three) to += 2;
    // What's put into the words isn't told: f'{x}', `${x}`.
    all.push({ text: q === '`' ? text.replace(/\$\{[^{}]*\}/g, NIL) : /[fF][rR]?$/.test(code.slice(Math.max(0, at - 2), at)) ? text.replace(/\{[^{}]*\}/g, NIL) : text, at, end: to + 1 });
    at = to;
  }
  return all;
}

/** What a piece of code hands to be run: the words of a call that runs, or of a variable such a call is given; a list of words also as one line. */
function handed(code: string, said: ReturnType<typeof strings>, ticks = false, call = RUN_CALL, opens = RUN_OPENS): string[] {
  const names = new Set<string>();
  for (const [, given] of code.matchAll(call)) for (const [name] of given!.matchAll(/[A-Za-z_]\w*/g)) names.add(name);
  const all: string[] = [];
  let row: string[] | null = null;
  let end = -1;
  for (const { text, at, end: to } of said) {
    // Behind another one of the same list, nothing but its commas.
    const goesOn = row && at - end < 60 && /^[\s,[\]]*[fbru]{0,2}$/i.test(code.slice(end, at));
    if (!goesOn) {
      if (row && row.length > 1) all.push(row.join(' '));
      const before = code.slice(Math.max(0, at - 120), at).replace(/[fbru]{1,2}$/i, '');
      const set = /([A-Za-z_]\w*)\s*(?::[^=\n]{0,40})?=\s*[[(]?\s*$/.exec(before);
      row = ticks && code[at] === '`' ? [] : opens.test(before) || (set && names.has(set[1]!)) ? [] : null;
    }
    row?.push(text);
    // Behind the first of a list it's a word given to that.
    if (row && (row.length === 1 || !text.startsWith(NIL))) all.push(text);
    end = to;
  }
  if (row && row.length > 1) all.push(row.join(' '));
  return all;
}

class Judge {
  steps = 0;
  chars = 0;
  /** What was written in this very command: by path, what went in. */
  files = new Map<string, Feed>();
  /** Folders with what was downloaded in them; `cloned`: all of it is. */
  loose: string[] = [];
  cloned: string[] = [];
  /** What a container sees of this machine, while its command is judged. */
  mounts: Array<{ from: string; to: string }> = [];
  /** Sessions of tmux begun in this command. */
  begun = new Set<string>();
  readonly cwd: string;
  readonly places: Places;
  readonly homes: string[];
  constructor(cwd: string | null, places: Places) {
    this.cwd = cwd ?? NOWHERE;
    this.places = places;
    this.homes = [places.home];
  }

  step(n = 1): void {
    if ((this.steps += n) > STEPS) yours('too_long');
  }

  // ---- Paths

  /** Where a path leads; one that begins with what can't be told stays so. */
  full(text: string, at: string): string {
    const path = this.leads(text, at);
    const m = this.mounts.find((m) => within(path, m.to));
    return m ? posix.join(m.from, path.slice(m.to === '/' ? 0 : m.to.length)).replace(/(?<=.)\/$/, '') : path;
  }

  leads(text: string, at: string): string {
    const path = text.replace(/^file:\/\//, '').replace(/^~(?=\/|$)/, this.places.home);
    if (path.startsWith('~')) return NIL;
    if (path.startsWith('/')) return posix.normalize(path).replace(/(?<=.)\/$/, '');
    if (HAS_NIL.test(path[0] ?? '')) return path;
    if (at.startsWith(NIL)) return `${NIL}/${posix.normalize(path)}`;
    return posix.join(at, path).replace(/(?<=.)\/$/, '');
  }

  inside(path: string): boolean {
    if (HAS_NIL.test(path[0] ?? NIL) || /(?:^|\/)\.\.(?:\/|$)/.test(path)) return false;
    return within(path, this.cwd) || ['/tmp', '/var/tmp', '/private/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders', this.places.temp].some((dir) => path !== dir && within(path, dir));
  }

  /** It decides what runs, who gets in, or what an agent may do. */
  settles(path: string): boolean {
    if (ANYWHERE.test(path)) return true;
    const home = this.homes.find((h) => within(path, h)) ?? /^\/(?:(?:home|Users)\/[^/]+|root)(?=\/|$)/.exec(path)?.[0] ?? /^[\0\x01](?=\/)/.exec(path)?.[0];
    if (home !== undefined && !(home !== NIL && this.inside(path) && !within(this.cwd, home))) {
      const rest = path.slice(home.length + 1);
      if (rest && (HOME.test(rest) || HOME_AGENT.test(rest))) return true;
    }
    return SYSTEM.test(path) && !within(path, this.cwd);
  }

  /** Something is written, changed or taken away at `path`; `from`: what's put there, by name. */
  writes(said: Said | undefined, ctx: Ctx, from: Said[] = []): string {
    if (!said) return '';
    this.step();
    const path = this.full(said.text, ctx.at);
    if (this.settles(path) || from.slice(0, 200).some((f) => this.settles(`${path === '/' ? '' : path}/${base(f.text)}`))) yours('settings_write');
    return path;
  }

  /** `wide`: whole folders, or any number of files. */
  removes(said: Said, ctx: Ctx, wide: boolean, deed: Deed = 'destructive_rm'): void {
    const path = this.writes(said, ctx);
    if (HAS_NIL.test(path[0] ?? NIL)) {
      if (wide || said.many || said.wild) yours(deed);
      return;
    }
    if (!wide && !said.wild && !said.many) return;
    if (!this.inside(path) || path === this.cwd || (said.wild && /^\*+$/.test(base(path)) && posix.dirname(path) === this.cwd) || (wide && /(?:^|\/)\.git(?:\/|$)/.test(path))) yours(deed);
  }

  content(path: string): Feed {
    return this.files.get(path) ?? ([...this.loose, ...this.cloned].some((dir) => within(path, dir)) ? { ...NONE, got: true } : NONE);
  }

  // ---- Words

  say(word: Word, ctx: Ctx, feed: Feed): Said {
    this.step();
    const out: Said = { text: '' };
    for (const part of word.parts) {
      if ('text' in part) {
        out.text += part.text;
        if (part.wild) out.wild = true;
      } else if ('name' in part) {
        const known = ctx.vars.get(part.name) ?? (/^[1-9]$/.test(part.name) ? ctx.given?.[Number(part.name) - 1] : undefined) ?? (part.name === 'HOME' ? { text: this.places.home } : part.name === 'PWD' ? { text: ctx.at } : part.name === 'TMPDIR' ? { text: '/tmp' } : part.name === 'OLDPWD' ? { text: NIL } : /^(?:USER|LOGNAME|SHELL|HOSTNAME|\$|\?|#|!|RANDOM|SECONDS)$/.test(part.name) ? { text: DIM } : { text: NIL, many: /^\?.*\[[@*]\]$|^[@*]$/.test(part.name) });
        out.text += known.text;
        for (const k of ['got', 'wild', 'many', 'byName'] as const) if (known[k]) out[k] = true;
      } else {
        const its = this.script(part.script, { ...ctx, vars: new Map(ctx.vars) }, feed);
        if (part.proc) (out.feed = its), (out.text += `/dev/fd/${DIM}`);
        else {
          out.text += its.text?.trimEnd() ?? (its.inside ? `${ctx.at}/${DIM}` : its.dark ? NIL : DIM);
          if (its.got) out.got = true;
          if (its.byName) out.byName = true;
          if (its.text === null) out.many = true;
        }
      }
      if (out.text.length > 20_000) yours('too_long');
    }
    if (out.text.startsWith('~') && word.parts[0] && 'text' in word.parts[0]) out.text = out.text.replace(/^~(?=\/|$)/, this.places.home);
    return out;
  }

  // ---- Scripts

  text(code: string, ctx: Ctx, feed: Feed = NONE): Feed {
    if (code.trim() === DIM) return NONE;
    if ((this.chars += code.length) > CHARS) yours('too_long');
    return this.script(parse(code), ctx, feed);
  }

  script(all: Script, ctx: Ctx, feed: Feed): Feed {
    let last = NONE;
    let sum: Feed | null = null;
    for (const [i, command] of all.entries()) {
      this.step();
      const pipes = !!all[i + 1]?.piped;
      const own = command.piped || pipes ? { ...ctx, vars: new Map(ctx.vars) } : ctx;
      if (own !== ctx) this.step(ctx.vars.size);
      const first = pipes ? all[i + 1]!.words[0]?.parts[0] : undefined;
      last = this.command(command, own, command.piped ? last : feed, first && 'text' in first ? first.text : null);
      if (pipes) continue;
      sum = sum ? { got: sum.got || last.got, dark: sum.dark || last.dark, byName: sum.byName || last.byName, inside: sum.inside && last.inside, text: sum.text !== null && last.text !== null ? `${sum.text}${last.text}` : sum.text === null && last === NONE ? null : last.text !== null && sum === NONE ? last.text : null } : last;
    }
    return sum ?? NONE;
  }

  command(c: Command, ctx: Ctx, feed: Feed, into: string | null): Feed {
    const outs: Said[] = [];
    for (const r of c.redirects) {
      if (r.body) {
        const said = this.say({ parts: r.body, row: false }, ctx, feed);
        feed = { ...NONE, got: !!said.got, text: said.text };
      } else if (r.to) {
        const said = this.say(r.to, ctx, feed);
        if (/^\/dev\/(?:tcp|udp)\//.test(said.text)) yours('pipe_to_shell');
        if (r.op === '<<<') feed = { ...NONE, got: !!said.got, dark: said.text === NIL, text: said.text };
        else if (r.op === '<' || r.op === '<&') {
          const path = this.full(said.text, ctx.at);
          if (SECRET.test(path)) yours('shows_secrets');
          feed = said.feed ?? this.content(path);
        } else if (r.op !== '>&' || !/^[\d-]+$/.test(said.text)) outs.push(said);
      }
    }
    const paths = outs.map((o) => this.writes(o, ctx));
    let out = c.group ? this.group(c, ctx, feed) : c.words.length ? this.words(c.words, ctx, feed, outs.length ? '>' : into) : NONE;
    for (const path of paths) if (path && !path.startsWith('/dev/')) this.files.set(path, out);
    // What only comes out as well may still go on.
    if (paths.length && !out.got) out = NONE;
    return out;
  }

  group(c: Command, ctx: Ctx, feed: Feed): Feed {
    const all = c.group!;
    const own = c.opener === '(' ? { ...ctx, vars: new Map(ctx.vars) } : ctx;
    // What it's told by isn't a command, but one may stand in there.
    if (c.opener === 'case') return this.script(all[0]?.words.length ? [{ ...all[0], words: [{ parts: [{ text: 'echo' }], row: false }, ...all[0].words] }, ...all.slice(1)] : all, own, feed);
    if (c.opener !== 'for' && c.opener !== 'select') return this.script(all, own, feed);
    const [head, ...body] = all;
    const words = head?.words ?? [];
    const name = words[0]?.parts[0];
    if (!name || !('text' in name)) return this.script(all, own, feed);
    const items = words.length > 2 ? words.slice(2).map((w) => this.say(w, own, feed)) : [{ text: NIL, many: true }];
    // Each of a few; of many, one that is inside and one that isn't.
    const each = items.length <= 12 ? items : [items.find((i) => i.wild || !this.inside(this.full(i.text, own.at))), items[0]].filter((i): i is Said => !!i);
    let out = NONE;
    for (const item of each) {
      own.vars.set(name.text, item);
      const its = this.script(body, own, feed);
      out = { got: out.got || its.got, dark: out.dark || its.dark, byName: out.byName || its.byName, inside: its.inside, text: each.length === 1 ? its.text : null };
    }
    return out;
  }

  sets(word: Word, ctx: Ctx, feed: Feed): boolean {
    const first = word.parts[0];
    const named = first && 'text' in first ? /^(\w+)(\+?)=/.exec(first.text) : null;
    if (!named) return false;
    const said = this.say(word, ctx, feed);
    const value: Said = { ...said, text: said.text.slice(named[0].length).replace(/^~(?=\/|$)/, this.places.home) };
    const was = ctx.vars.get(named[1]!);
    // Put to something else before: which of them it is can't be told.
    ctx.vars.set(named[1]!, named[2] || (was && was.text !== value.text) ? { text: NIL, got: value.got || was?.got, many: true } : value);
    return true;
  }

  words(all: Word[], ctx: Ctx, feed: Feed, into: string | null): Feed {
    let i = 0;
    while (i < all.length && this.sets(all[i]!, i === 0 && all.length === 1 ? ctx : i + 1 < all.length ? { ...ctx, vars: ctx.vars } : ctx, feed)) i++;
    if (i === all.length) return NONE;
    const said = all.slice(i).flatMap((w) => (ctx.given && w.parts.length === 1 && 'name' in w.parts[0]! && /^[@*]$/.test(w.parts[0].name) ? ctx.given : [this.say(w, ctx, feed)]));
    if (!said.length) return NONE;
    // A variable's words are words of their own.
    if (/\s/.test(said[0]!.text.trim()) && all[i]!.parts.some((p) => 'name' in p)) said.splice(0, 1, ...said[0]!.text.trim().split(/\s+/).map((text) => ({ text, got: said[0]!.got })));
    return this.run(said, ctx, feed, into);
  }

  // ---- What runs

  run(words: Said[], ctx: Ctx, feed: Feed, into: string | null = null): Feed {
    this.step(1 + words.length);
    if (words[0]?.wild && /[*?]|\[[^\]]+\]/.test(words[0].text)) yours('unread');
    for (let i = 0; i < words.length; ) {
      const { text, got, feed: made } = words[i]!;
      if (got || made?.got) yours('pipe_to_shell');
      if (/^\w+\+?=/.test(text)) {
        i++;
        continue;
      }
      if (!text) return NONE;
      const name = base(text).replace(/\.exe$/, '');
      if (!name || HAS_NIL.test(name)) yours('unread');
      const args = words.slice(i + 1);
      if (text.includes('/')) this.interpret(this.content(this.full(text, ctx.at)), 'sh', ctx, args);
      const wraps = Object.hasOwn(WRAPS, name) ? WRAPS[name]! : null;
      if (wraps) {
        if (name === 'env') {
          const s = args.findIndex((a) => /^(?:-S|--split-string)/.test(a.text));
          if (s >= 0 && args.slice(0, s).every((a) => /^-|=/.test(a.text))) return this.text([args[s]!.text.replace(/^(?:-S|--split-string)=?/, ''), ...args.slice(s + 1).map((a) => a.text)].join(' '), ctx, feed);
        }
        if (name === 'flock' && args.some((a) => a.text === '-c')) return this.text(args[args.findIndex((a) => a.text === '-c') + 1]?.text ?? '', ctx, feed);
        let at = i + 1;
        let own = wraps[1] ?? 0;
        let run = !Object.hasOwn(BY_WORD, name);
        for (; at < words.length; at++) {
          const w = words[at]!.text;
          if (w === '--') own = 0;
          else if (w.startsWith('-') && w !== '-') at += wraps[0].has(w) ? 1 : 0;
          else if (own > 0) (own--, (run ||= BY_WORD[name]!.test(w)));
          else if (!run || !(name === 'env' || name.endsWith('env')) || !/^\w+=/.test(w)) break;
          if (!run && !w.startsWith('-') && !BY_WORD[name]!.test(w)) break;
        }
        if (run && at < words.length) {
          this.step();
          i = at;
          continue;
        }
        if (name === 'env' && !args.some((a) => /^-./.test(a.text)) && !/^(?:e|f)?grep$|^rg$|^wc$/.test(into ?? '')) yours('shows_secrets');
        if (run) return NONE;
      }
      return this.one(name, args, ctx, feed, into);
    }
    return NONE;
  }

  /** Other sessions of tmux: ended, or typed into, past what asks here. One begun in this very command is its own. */
  tmux(words: string[]): void {
    for (const [i, w] of words.entries()) {
      if (/^kill-ser/.test(w)) yours('ends_by_name');
      const [ends, types] = [/^kill-ses/.test(w), /^(?:send|send-k[a-z-]*|paste[a-z-]*)$/.test(w)];
      if (/^(?:new|new-s[a-z-]*)$/.test(w)) for (const [k, o] of words.entries()) if (k > i && (/^-[a-zA-Z]*s$/.test(o) || (/^-s./.test(o)))) this.begun.add(/^-s./.test(o) ? o.slice(2) : (words[k + 1] ?? ''));
      if (!ends && !types) continue;
      const its = words.slice(i + 1, words.indexOf(';', i) < 0 ? undefined : words.indexOf(';', i));
      const t = its.findIndex((o) => /^-[a-zA-Z]*t/.test(o));
      const to = t < 0 ? null : its[t]!.replace(/^-[a-zA-Z]*t/, '') || (its[t + 1] ?? '');
      if ((to !== null && !this.begun.has(to.replace(/^=/, '').replace(/:.*$/s, ''))) || (ends && its.some((o) => /^-[a-zA-Z]*a/.test(o)))) yours(ends ? 'ends_by_name' : 'answers_another');
    }
  }

  /** What an interpreter is given to run. */
  interpret(feed: Feed, by: string, ctx: Ctx, given?: Said[]): Feed {
    if (feed.got) yours('pipe_to_shell');
    if (feed.dark) yours('unread');
    if (feed.text === null) return NONE;
    return by === 'sh' ? this.text(feed.text, given ? { at: ctx.at, vars: new Map(ctx.vars), given } : ctx) : (this.code(feed.text, by, ctx, NONE, given), NONE);
  }

  code(code: string, by: string, ctx: Ctx, feed: Feed, args: Said[] = []): void {
    if (SAYS_ENV.test(code.length > 20_000 ? code.slice(0, 20_000) : code)) yours('shows_secrets');
    if ((this.chars += code.length) > CHARS) yours('too_long');
    if (code.trim() === NIL) yours('unread');
    const online = feed.got || ONLINE.test(code);
    if (online && EVALS.test(code)) yours('pipe_to_shell');
    const said = strings(code);
    this.step(said.length);
    const homely = /home|expanduser|~|HOME/.test(code);
    const writes = WRITES.test(code);
    const removes = REMOVES.test(code);
    for (const s of handed(code, said, /^(?:perl|ruby|php)$/.test(by))) if (s.replaceAll(NIL, '').trim()) this.text(s, { at: ctx.at, vars: new Map() });
    for (const { text: s } of said) {
      if (!s || s.length > 1000) continue;
      if (/^[~./\w][^\n]*$/.test(s) && !/\s/.test(s)) {
        const path = this.full(s, ctx.at);
        if (writes && !/^\/(?:proc|sys|dev|bin|usr\/(?:local\/)?bin)(?:\/|$)/.test(path) && (this.settles(path) || (homely && /^\/?\.\w/.test(s) && this.settles(`${this.places.home}/${s.replace(/^\//, '')}`)))) yours('settings_write');
      }
      if (SECRET.test(s) && /[/.]/.test(s) && /print|console|stdout|puts|echo/.test(code)) yours('shows_secrets');
    }
    if (removes) for (const [, given] of code.matchAll(REMOVED)) {
      const names = [...given!.matchAll(/[A-Za-z_]\w*/g)].slice(0, 20).map(([name]) => name);
      if (HOMELY.test(given!) || (HOMELY.test(code) && names.some((name) => HOMELY.test(new RegExp(`\\b${name}\\s*=(?!=)([^;\\n]{0,200})`).exec(code)?.[1] ?? '')))) yours('destructive_rm');
    }
    if (removes) for (const s of handed(code, said, false, REMOVE_CALL, REMOVE_OPENS)) if (/^[^\n]{1,1000}$/.test(s) && !/\s/.test(s)) this.removes({ text: homely && !/^[~/]/.test(s) && /home\w*\s*\(|\.home\b/i.test(code) ? `~/${s}` : s }, ctx, true);
    if (removes && [...code.matchAll(REMOVE_CALL)].some(([, given]) => /argv|environ|process\.env|input/.test(given!))) for (const a of args.length ? args : [{ text: NIL }]) if (!a.text.startsWith('-')) this.removes(a, ctx, true);
  }

  // ---- By name

  one(name: string, args: Said[], ctx: Ctx, feed: Feed, into: string | null): Feed {
    const words = args.map((a) => a.text);
    const plain = args.filter((a) => !a.text.startsWith('-') || a.text === '-');
    const has = (re: RegExp) => words.some((w) => re.test(w));
    const pass: Feed = { ...NONE, got: feed.got, dark: feed.dark, byName: feed.byName };
    if (Object.hasOwn(ALWAYS, name)) yours(ALWAYS[name]!);
    if (/^[A-Z][a-z]+-[A-Z]\w+$/.test(name) && Object.hasOwn(ALWAYS, name.toLowerCase())) yours(ALWAYS[name.toLowerCase()]!);
    if (READERS.has(name)) for (const a of plain) if ([SECRET, SECRETS].some((re) => re.test(this.full(a.text.replace(/^@/, ''), ctx.at)))) yours('shows_secrets');
    if (BUILDS.test(name) && !/^(?:view|info|ls|list|search|--version)$/.test(plain[0]?.text ?? '')) this.builds(args, ctx);
    if (SHELLS.has(name)) return this.shell(name, args, ctx, feed);
    const by = lang(name);
    if (by) return this.interpreter(by, args, ctx, feed);
    if (/^(?:pwsh|powershell)$/.test(name)) return this.powershell(args, ctx, feed);
    if (name === 'git') return this.git(args, ctx);
    if (DB.test(name)) return this.database(name, args, plain, ctx, feed);

    switch (name) {
      case 'eval': case 'trap': case 'alias': {
        const its = name === 'eval' ? args : args.slice(0, name === 'trap' ? 1 : args.length);
        if (its.some((a) => a.got)) yours('pipe_to_shell');
        const code = its.map((a) => (name === 'alias' ? a.text.replace(/^[\w.-]+=/, '') + '\n' : a.text)).join(' ');
        if (/^\s*\0\s*$/.test(code)) yours('unread');
        return name === 'trap' && /^(?:-|-[lp])?$/.test(code) ? NONE : this.text(code, ctx, feed);
      }
      case '.': case 'source': return args[0] ? this.interpret(args[0].feed ?? (/^(?:-|\/dev\/stdin)$/.test(words[0]!) ? feed : this.content(this.full(words[0]!, ctx.at))), 'sh', ctx) : NONE;
      case 'cd': case 'pushd': {
        const to = words.find((w) => !/^-./.test(w)) ?? '~';
        ctx.at = to === '-' ? NIL : this.full(to, ctx.at);
        if (HAS_NIL.test(ctx.at)) ctx.at = NIL;
        return NONE;
      }
      case 'export': case 'declare': case 'typeset': case 'local': case 'readonly': case 'set': case 'printenv':
        if (!plain.length && (name === 'printenv' || !args.length || has(/^-[px]+$/)) && !/^(?:e|f)?grep$|^rg$|^wc$/.test(into ?? '')) yours('shows_secrets');
        if (name !== 'set' && name !== 'printenv') for (const a of plain) this.put(a, ctx);
        return NONE;
      case 'read': case 'mapfile': case 'readarray':
        for (const a of plain) ctx.vars.set(a.text, feed.inside ? { text: `${ctx.at}/${DIM}` } : { text: NIL, got: feed.got, many: true });
        return NONE;
      case 'function': return this.run(args.slice(1).filter((a) => a.text !== '{' && a.text !== '()'), ctx, feed);
      case 'echo': case 'printf': return this.echo(name, args);
      case 'pwd': return { ...NONE, text: ctx.at.startsWith(NIL) ? null : ctx.at };
      case 'which': case 'basename': case 'dirname': case 'realpath': case 'readlink': {
        const path = plain.at(-1)?.text;
        if (!path || HAS_NIL.test(path)) return { ...NONE, dark: !!path?.includes(NIL) };
        return { ...NONE, text: name === 'basename' ? base(path) : name === 'dirname' ? posix.dirname(path) : name === 'which' ? path : this.full(path, ctx.at) };
      }
      case 'mktemp': return has(/^(?:-p|--tmpdir=|\/)/) ? { ...NONE, dark: true } : { ...NONE, text: `/tmp/${DIM}` };
      case 'xargs': case 'parallel': return this.xargs(args, ctx, feed);
      case 'find': case 'gfind': return this.find(args, ctx);
      case 'fd': case 'fdfind': return this.fd(args, ctx);
      case 'watch': case 'hyperfine': case 'concurrently': case 'entr': case 'script': case 'nodemon': case 'onchange': case 'chokidar': case 'npm-run-all':
        for (const a of plain) if (/\s/.test(a.text)) this.text(a.text, ctx);
        return name === 'watch' || name === 'entr' ? this.run(args.slice(Math.max(0, words.findIndex((w) => !/^-|^[\d.]+$/.test(w)))), ctx, NONE) : NONE;
      case 'ssh': case 'mosh': case 'autossh': return this.ssh(name, args, ctx, feed);
      case 'rm': case 'unlink': case 'shred': case 'srm': case 'truncate': case 'Remove-Item': case 'rmdir': {
        const wide = name === 'Remove-Item' ? has(/^-r/i) : has(/^(?:--recursive|-[a-zA-Z]*[rR][a-zA-Z]*)$/);
        for (const a of plain) this.removes(a, ctx, wide && name !== 'truncate');
        return NONE;
      }
      case 'tee': case 'sponge':
        for (const a of plain) this.files.set(this.writes(a, ctx), feed);
        return feed;
      case 'touch': case 'chmod': case 'chown': case 'chattr': case 'setfacl': case 'Set-Content': case 'Add-Content': case 'Out-File': case 'New-Item': case 'patch': case 'ed': case 'ex': case 'mkfifo': case 'plutil':
        for (const a of plain) this.writes(a, ctx);
        if (name === 'chmod' && has(/^(?:[ugoa]*\+[rwx]*s|[4267]\d{3})$/)) yours('settings_write');
        return NONE;
      case 'cp': case 'mv': case 'ln': case 'install': case 'ditto': case 'scp': case 'Copy-Item': case 'Move-Item': return this.copies(name, args, plain, ctx);
      case 'rsync': return this.rsync(args, plain, ctx);
      case 'sed': case 'gsed':
        if (has(/^(?:-[a-zA-Z]*i|--in-place)/)) for (const a of plain) this.writes(a, ctx);
        return this.through(plain, { ...pass, dark: feed.dark || feed.text !== null }, ctx);
      case 'dd':
        for (const w of words) if (w.startsWith('of=')) this.writes({ text: w.slice(3) }, ctx);
        return pass;
      case 'cat': case 'bat': case 'tac': case 'head': case 'tail': case 'less': case 'more': {
        if (!plain.length || words.includes('-')) return name === 'cat' ? feed : { ...pass, dark: feed.dark || feed.text !== null };
        const all = plain.map((a) => a.feed ?? this.content(this.full(a.text, ctx.at)));
        return { ...NONE, got: all.some((f) => f.got), dark: all.some((f) => f.dark), text: all.length === 1 ? all[0]!.text : null };
      }
      case 'base64': case 'base32': case 'xxd': case 'openssl': case 'gunzip': case 'zcat': case 'gzip': case 'xz': case 'unxz': case 'zstd': case 'bzip2': case 'gpg': case 'uudecode': case 'tr': case 'rev': case 'gzcat': {
        if (name === 'openssl' && has(/^(?:rsa|pkey|ec|genrsa|genpkey|pkcs12|pkcs8)$/) && !has(/^-(?:noout|pubout|check)$/)) yours('shows_secrets');
        if (name === 'gpg' && has(/^--(?:export-secret|delete|import|gen-key|full-gen|quick-|edit-key|recv-keys)/)) yours(has(/^--export-secret/) ? 'shows_secrets' : 'settings_write');
        for (const a of plain) if (this.content(this.full(a.text, ctx.at)).got) for (const ext of ['.gz', '.xz', '.zst', '.bz2']) if (a.text.endsWith(ext)) this.files.set(this.full(a.text.slice(0, -ext.length), ctx.at), { ...NONE, got: true });
        return { ...pass, got: feed.got || plain.some((a) => this.content(this.full(a.text, ctx.at)).got), dark: name === 'tr' || name === 'rev' ? feed.dark || feed.text !== null : has(/^(?:-d|-D|--decode|-r|-rp?|-dc?|--decrypt|enc|dgst|-cd)$/) || !/^(?:base64|base32|xxd|openssl|gpg)$/.test(name) };
      }
      case 'curl': return this.curl(args, ctx);
      case 'wget': case 'aria2c': {
        const o = words.findIndex((w) => /^-[a-zA-Z]*O/.test(w) || /^--output-document|^-o$|^--out/.test(w));
        const to = o < 0 ? null : words[o]!.replace(/^-[a-zA-Z]*O|^--[a-z-]+=?|^-o$/, '') || words[o + 1] || '';
        if (has(/^--method=(?:DELETE)$/i) && !plain.some((a) => LOOPBACK.test(a.text))) yours('remote_delete');
        const dir = words[words.findIndex((w) => /^(?:-P|--directory-prefix|-d)$/.test(w)) + 1];
        if (to === '-') return { ...NONE, got: !plain.some((a) => LOOPBACK.test(a.text)), dark: true };
        for (const a of to ? [{ text: to }] : plain.filter((p) => /[/.]/.test(p.text)).map((p) => ({ text: base(p.text.split(/[?#]/)[0]!) || 'index.html' }))) this.files.set(this.writes(!to && dir && has(/^(?:-P|--directory-prefix|-d)$/) ? { text: `${dir}/${a.text}` } : a, ctx), { ...NONE, got: true });
        return NONE;
      }
      case 'http': case 'https': case 'xh': case 'xhs':
        if (has(/^DELETE$/) && !plain.some((a) => LOOPBACK.test(a.text))) yours('remote_delete');
        return { ...NONE, got: true };
      case 'iwr': case 'irm': case 'Invoke-WebRequest': case 'Invoke-RestMethod': case 'lynx': case 'w3m': case 'ftp': case 'sftp': return { ...NONE, got: true };
      case 'nc': case 'ncat': case 'socat': case 'netcat': case 'telnet':
        if (has(/^-[a-z]*[ec]$|EXEC:|SYSTEM:|^--(?:sh-)?exec/)) yours('pipe_to_shell');
        return { ...NONE, got: true };
      case 'tar': case 'bsdtar': case 'gtar': case 'unzip': case '7z': case '7za': case 'cpio': {
        const file = plain.find((a) => /\.(?:t?gz|tar|zip|t?xz|tbz2?|bz2|zst|7z|jar)$/.test(a.text));
        const got = feed.got || args.some((a) => this.content(this.full(a.text, ctx.at)).got);
        const d = words.findIndex((w) => /^(?:-C|--directory|-d)$/.test(w));
        const to = d >= 0 ? args[d + 1] : undefined;
        if (to) this.writes(to, ctx);
        if (got || (file && this.content(this.full(file.text, ctx.at)).got)) {
          const into = to ? this.full(to.text, ctx.at) : ctx.at;
          this.loose.push(into);
          // A folder of its own, all of it from there.
          if (!within(this.cwd, into)) this.cloned.push(into);
        }
        return pass;
      }
      case 'kill': {
        if (words.includes('-1') && words.length > 1 && words.at(-1) === '-1') yours('ends_by_name');
        if (args.some((a) => a.byName)) yours('ends_by_name');
        return NONE;
      }
      case 'fuser':
        if (has(/^-[a-z]*k/)) yours('ends_by_name');
        return { ...NONE, byName: true };
      case 'lsof': {
        // Who listens on a port isn't found by name; but ah's own port isn't one to free.
        const ports = args.flatMap((a, i) => (/^-[a-zA-Z]*i(?![a-zA-Z]*$)(.+)$/.exec(a.text)?.[1] ?? (/^-[a-zA-Z]*i$/.test(a.text) ? (words[i + 1] ?? '') : [])));
        const told = ports.length > 0 && ports.every((p) => /:\d+(?:,\d+)*$/.test(p) && !/[:,]7681(?:,|$)/.test(p));
        return { ...NONE, byName: !told || has(/^-[a-zA-Z]*c/) };
      }
      case 'pgrep': case 'pidof': case 'ss': return { ...NONE, byName: true };
      case 'ps': return { ...NONE, byName: true };
      case 'Stop-Process': case 'taskkill': return yours('ends_by_name');
      case 'tmux': this.tmux(words);
        for (const [i, a] of args.entries()) if (/^(?:new|new-session|neww|new-window|splitw|split-window|respawn-pane|respawn-window|send|send-keys|run|run-shell|if|if-shell|pipe-pane|display-popup|popup)$/.test(a.text)) { this.text(args.slice(i + 1).filter((w) => !/^-|^(?:Enter|C-m)$/.test(w.text)).map((w) => w.text).join(' '), { at: ctx.at, vars: new Map() }); for (const w of args.slice(i + 1)) if (/\s/.test(w.text)) this.text(w.text, { at: ctx.at, vars: new Map() }); break; }
        return NONE;
      case 'crontab':
        if (!has(/^-l$/)) yours('settings_write');
        return NONE;
      case 'ssh-keygen':
        if (has(/^-y$/)) yours('shows_secrets');
        if (has(/^-R$/) || (!has(/^-(?:l|F|B|Y)$/) && !args.some((a, i) => words[i - 1] === '-f' && !this.settles(this.full(a.text, ctx.at))))) yours('settings_write');
        return NONE;
      case 'defaults': case 'gsettings': case 'dconf': case 'networksetup': case 'scutil': case 'hostnamectl': case 'timedatectl': case 'localectl': case 'sysctl': case 'spctl': case 'csrutil': case 'tccutil':
        if (has(/^(?:write|delete|import|set|reset|load|set-\S+|-set\S*|--set|-w|--master-disable|disable|enable|\S+=\S*)$/)) yours('settings_write');
        return NONE;
      case 'mount': case 'umount': case 'modprobe': case 'insmod': case 'fdisk': case 'parted':
        if (args.length && !has(/^-l$/)) yours('settings_write');
        return NONE;
      case 'pacman': case 'yay': case 'paru':
        if (!/^(?:-(?:Q|F|Ss|Si|Sl|Sg|T)[a-z]*|--(?:query|version|help))$/.test(words[0] ?? '')) yours('machine_software');
        return NONE;
      case 'dpkg': case 'rpm':
        if (!/^(?:-[lLSspq][a-z]*|--(?:get-selections|list|status|query|version|print-architecture))$/.test(words[0] ?? '')) yours('machine_software');
        return NONE;
      case 'nix-env': return has(/^(?:-q\w*|--query)$/) ? NONE : yours('machine_software');
      case 'softwareupdate': return has(/^(?:-i\w*|--install|-d|--download)$/) ? yours('machine_software') : NONE;
      case 'cmake':
        if (has(/^--install$/) || (has(/^--target$/) && has(/^install$/))) yours('machine_software');
        return NONE;
      case 'code': case 'cursor': case 'codium':
        if (has(/^--(?:un)?install-extension/)) yours('machine_software');
        break;
      case 'pip': case 'pip3':
        if (/^(?:install|uninstall)$/.test(plain[0]?.text ?? '') && has(/^(?:--user|--break-system-packages|--target=?\/|--prefix=?\/)/)) yours('machine_software');
        if (plain[0]?.text === 'config' && has(/^(?:set|unset|edit)$/)) yours('settings_write');
        return NONE;
      case 'redis-cli': case 'valkey-cli':
        if (has(/^(?:flushall|flushdb|shutdown|swapdb|script|function|failover|replicaof|slaveof)$/i) || (has(/^config$/i) && has(/^set$/i)) || SQL.test(feed.text ?? '') || /\bflush(?:all|db)\b/i.test(feed.text ?? '')) yours('sql_destructive');
        return NONE;
      case 'pg_restore': case 'mongorestore':
        if (has(/^(?:-c|--clean|--drop)$/)) yours('sql_destructive');
        return NONE;
      case 'npx': case 'bunx': case 'uvx': return this.runner(name, args, ctx, feed);
      case 'docker-compose': case 'podman-compose': return this.compose(words);
    }

    if (name === 'pnpm' || name === 'npm' || name === 'yarn' || name === 'bun' || name === 'pipx' || name === 'uv' || name === 'nix' || name === 'nix-shell' || name === 'cargo' || name === 'go') {
      const line = `${name} ${words.filter((w, i) => !w.startsWith('-') || i === 1).join(' ')}`;
      if (FETCHES.test(line.slice(0, 2000)) && !/^(?:--help|-h|--no-install|--offline)$/.test(words[1] ?? '')) {
        // `uv run` and `go run .` are the project's own.
        this.run(args.slice(Math.max(0, words.findIndex((w) => !w.startsWith('-')) + 1)).filter((a, k) => k > 0 || !a.text.startsWith('-')), ctx, feed);
        yours('fetches_and_runs');
      }
      if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
        const first = words.findIndex((w) => !w.startsWith('-'));
        if (/^(?:exec|x)$/.test(words[first] ?? '')) return name === 'npm' ? this.runner('npx', args.slice(first + 1), ctx, feed) : this.run(this.past(args.slice(first + 1), set('-C --dir --filter -F -c')), ctx, feed);
        if (has(/^(?:-g|--global|--location=global)$/) && /^(?:i|install|add|remove|rm|un|uninstall|up|update|upgrade|link)$/.test(plain[0]?.text ?? '')) yours('machine_software');
        // A project's program by its name, as these run it.
        for (const [i, a] of args.entries()) if (!a.text.startsWith('-') && name !== 'npm') {
          if (Object.hasOwn(LOOKS, a.text) || (Object.hasOwn(DOES, a.text) && !/^(?:npm|make|go|pass|migrate|op|node)$/.test(a.text)) || /^(?:playwright|node|tsx|ts-node)$/.test(a.text)) return this.run(args.slice(i), ctx, feed);
          if (!words[i - 1]?.startsWith('-')) break;
        }
      }
    }
    if (/^(?:docker|podman|nerdctl)$/.test(name)) {
      const at = this.verb(words, /^(?:exec|run|compose|build|buildx|rm|create)$/);
      if (at >= 0) {
        const verb = words[at]!;
        const rest = args.slice(at + 1);
        if (verb === 'compose') return this.compose(words.slice(at + 1), rest, ctx, feed);
        if (verb === 'exec' || verb === 'run') {
          const its = this.past(rest, set('-e --env -v --volume -p --publish --name -w --workdir -u --user --network --net --entrypoint --mount --env-file -h --hostname --platform -l --label -m --memory --cpus --add-host --gpus --shm-size --tmpfs --restart')).slice(1);
          if (!its.length) return NONE;
          const own = rest.slice(0, rest.length - its.length);
          const mounts = own.flatMap((a, k) => {
            const its = /^(?:-v|--volume)$/.test(own[k - 1]?.text ?? '') ? a.text : /^(?:-v|--volume=)(?=[^=])(.+)$/.exec(a.text)?.[1];
            const [from, to] = its ? its.split(':') : /^(?:--mount$|--mount=)/.test(own[k - 1]?.text ?? '') || a.text.startsWith('--mount=') ? [/(?:source|src)=([^,]*)/.exec(a.text)?.[1], /(?:target|destination|dst)=([^,]*)/.exec(a.text)?.[1]] : [];
            return from && to && /^[~/.\0\x01]/.test(from) ? [{ from: this.full(from, ctx.at), to: posix.normalize(to).replace(/(?<=.)\/$/, '') }] : [];
          });
          const w = own.findIndex((a) => /^(?:-w|--workdir)$/.test(a.text));
          const was = this.mounts;
          const at = w >= 0 ? (own[w + 1]?.text ?? NIL) : NIL;
          this.mounts = mounts;
          const out = this.run(its, { at: at.startsWith('/') && mounts.length ? at : NIL, vars: new Map() }, feed);
          this.mounts = was;
          return out;
        }
        if (/^build/.test(verb) && has(/^--push$/)) yours('publishes');
        if (verb === 'rm' && has(/^-[a-z]*v[a-z]*$|^--volumes$/)) yours('remote_delete');
      }
    }
    if (name === 'kubectl' || name === 'oc') {
      const at = words.indexOf('exec');
      const dash = words.indexOf('--');
      if (at >= 0 && dash > at) return this.run(args.slice(dash + 1), { at: NIL, vars: new Map() }, feed);
      if (has(/^secrets?(?:\/|$)/) && has(/^(?:-o|--output)/) && !has(/^(?:-o)?name$/)) yours('shows_secrets');
    }
    if (name === 'gh' || name === 'glab') {
      const at = this.verb(words, /^(?:api)$/);
      if (at >= 0) this.api(words.slice(at + 1));
      if (words[0] === 'auth' && words[1] === 'status' && has(/^(?:-t|--show-token)/)) yours('shows_secrets');
      if (words[0] === 'repo' && words[1] === 'clone') this.clone(plain.slice(2), ctx);
      if (words[0] === 'release' && words[1] === 'download') this.loose.push(ctx.at);
      this.does(name, args, has);
      return { ...NONE, got: true };
    }
    if (/^(?:claude|codex|gemini|agy|cursor-agent|opencode|qwen|copilot|droid|amp|kimi|grok|goose|crush)$/.test(name) && has(/^(?:--dangerously-\S+|--yolo|--allow-all\S*|--force|--auto-approve\S*|bypassPermissions|--permission-mode=bypassPermissions|danger-full-access|--sandbox=danger-full-access)$/)) yours('agent_unasked');
    this.looks(name, words, has);
    this.does(name, args, has);
    return READERS.has(name) ? this.through(plain, pass, ctx) : pass;
  }

  /** Runs what a folder's own files say: not one with what was downloaded a moment ago, nor a file of those. */
  builds(args: Said[], ctx: Ctx): void {
    const dirs = [ctx.at];
    for (const [i, { text }] of args.entries()) {
      const m = /^(?:-C|--directory|--prefix|--dir|--cwd|--project|-f|--file|--makefile|--manifest-path|-p)(?:=(.*)|$)/.exec(text) ?? /^-C(.+)$/.exec(text);
      const to = m ? this.full(m[1] || (args[i + 1]?.text ?? '.'), ctx.at) : null;
      if (to && this.files.get(to)?.got) yours('pipe_to_shell');
      if (to) dirs.push(to);
    }
    for (const dir of dirs) {
      if (this.cloned.some((from) => within(dir, from))) yours('pipe_to_shell');
      this.step(this.files.size);
      for (const [path, feed] of this.files) if (feed.got && posix.dirname(path) === dir && RECIPE.test(base(path))) yours('pipe_to_shell');
    }
  }

  /** What a filter puts out has come from where its files did. */
  through(files: Said[], out: Feed, ctx: Ctx): Feed {
    return out.got || !files.some((a) => this.content(this.full(a.text, ctx.at)).got) ? out : { ...out, got: true };
  }

  /** Where the word stands that says what is done: the first that's no option, or one that may be an option's value before it. */
  verb(words: string[], is: RegExp): number {
    for (let i = 0, after = false; i < words.length; i++) {
      const w = words[i]!;
      if (w.startsWith('-')) after = !w.includes('=');
      else if (is.test(w)) return i;
      else if (!after) return -1;
      else after = false;
    }
    return -1;
  }

  looks(name: string, words: string[], has: (re: RegExp) => boolean): void {
    if (!Object.hasOwn(LOOKS, name)) return;
    const [deed, valued, reads] = LOOKS[name]!;
    if (/^--?(?:version|help|V|h|prefix|cellar|repository)$/.test(words[0] ?? '--help') || only(words, 'help')) return;
    if ((TRIES.has(name) && only(words, 'dry-run')) || (/^ansible/.test(name) && has(/^--(?:check|syntax-check|list-hosts|list-tasks)$/))) return;
    const its: string[] = [];
    for (let i = 0; i < words.length && its.length < 6; i++) if (words[i]!.startsWith('-')) i += valued.has(words[i]!) ? 1 : 0;
      else its.push(words[i]!);
    if (!reads.test(its.join(' '))) yours(its.some((w) => w.includes(NIL)) ? 'unread' : deed);
  }

  does(name: string, args: Said[], has: (re: RegExp) => boolean): void {
    if (!Object.hasOwn(DOES, name)) return;
    const words = args.map((a) => a.text);
    if (only(words, 'help') || (TRIES.has(name) && only(words, 'dry-run'))) return;
    const leads = (path: RegExp[], from: number): boolean => {
      for (let i = from, after = false; i < words.length; i++) {
        const w = words[i]!;
        this.step();
        if (path.length && path[0]!.test(w) && (path.length === 1 || leads(path.slice(1), i + 1))) return true;
        if (w.startsWith('-')) after = !w.includes('=');
        else if (!after) return false;
        else after = false;
      }
      return false;
    };
    if (leads([/^\0$/], 0)) yours('unread');
    for (const [deed, path] of DOES[name]!) if (leads(pathOf(path), 0)) yours(deed);
  }

  put(said: Said, ctx: Ctx): void {
    const at = said.text.indexOf('=');
    if (at > 0) ctx.vars.set(said.text.slice(0, at), { ...said, text: said.text.slice(at + 1).replace(/^~(?=\/|$)/, this.places.home) });
  }

  past(args: Said[], valued: Set<string>): Said[] {
    let i = 0;
    while (args[i]?.text.startsWith('-') && args[i]!.text !== '--') i += valued.has(args[i]!.text) ? 2 : 1;
    return args.slice(args[i]?.text === '--' ? i + 1 : i);
  }

  echo(name: string, args: Said[]): Feed {
    const got = args.some((a) => a.got);
    let its = args;
    while (its[0] && /^-[neE]+$/.test(its[0].text)) its = its.slice(1);
    let text = its.map((a) => a.text).join(' ');
    if (name === 'printf' && its.length > 1) {
      const rest = its.slice(1).map((a) => a.text);
      const form = its[0]!.text;
      text = '';
      do text += form.replace(/%[-\d.]*[a-zA-Z]/g, () => rest.shift() ?? ''); while (rest.length && /%/.test(form) && text.length < 20_000);
    }
    return { ...NONE, got, text: `${text.replaceAll('\\n', '\n')}\n` };
  }

  shell(name: string, args: Said[], ctx: Ctx, feed: Feed): Feed {
    let code = false;
    for (let i = 0; i < args.length; i++) {
      const { text, got, feed: made } = args[i]!;
      if (name === 'busybox' && i === 0) return this.run(args, ctx, feed);
      if (/^-[a-zA-Z]*c$|^--command$/.test(text) || (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(text) && !text.startsWith('--'))) code = true;
      else if (/^[-+]O$|^-o$|^--(?:rcfile|init-file)$/.test(text)) i++;
      else if (text === '-s' || text === '-' || /^\/dev\/(?:stdin|fd\/0)$/.test(text)) return this.interpret(feed, 'sh', ctx);
      else if (text.startsWith('-') || text.startsWith('+')) continue;
      else if (code) {
        if (got) yours('pipe_to_shell');
        if (text.trim() === NIL) yours('unread');
        return this.text(text, { at: ctx.at, vars: new Map(ctx.vars), given: args.slice(i + 2) }, feed);
      } else {
        if (got) yours('pipe_to_shell');
        this.interpret(made ?? this.content(this.full(text, ctx.at)), 'sh', ctx, args.slice(i + 1));
        return { ...NONE, got: feed.got };
      }
    }
    return code ? yours('unread') : this.interpret(feed, 'sh', { ...ctx, vars: new Map(ctx.vars) });
  }

  interpreter(by: string, args: Said[], ctx: Ctx, feed: Feed): Feed {
    const out: Feed = { ...NONE, got: feed.got, byName: feed.byName };
    let said = false;
    /** `node --test a b`: each is run. */
    let tests = false;
    const inPlace = by === 'perl' || by === 'ruby' ? args.some((a) => /^-[a-zA-Z0-9]*i/.test(a.text)) : by === 'awk' && args.some((a, i) => a.text === 'inplace' && /^-i/.test(args[i - 1]?.text ?? ''));
    if (inPlace) for (const a of args) if (!a.text.startsWith('-')) this.writes(a, ctx);
    for (let i = 0; i < args.length; i++) {
      const { text, got, feed: made } = args[i]!;
      if (CODE[by]!.test(text) || (by === 'deno' && text === 'eval') || /^--(?:eval|print)=/.test(text)) {
        const code = text.includes('=') ? { text: text.slice(text.indexOf('=') + 1), got } : args[++i];
        if (!code) break;
        if (code.got) yours('pipe_to_shell');
        this.code(code.text, by, ctx, feed, args.slice(i + 1));
        said = true;
      } else if (by === 'awk' && !text.startsWith('-')) {
        this.code(text, by, ctx, NONE);
        return this.through(args.slice(i + 1), out, ctx);
      } else if (by === 'python' && text === '-m') return this.run([{ text: (args[i + 1]?.text ?? '').replace(/^(?:venv|pytest|unittest|http\.server|json\.tool)$/, 'true') || 'true' }, ...args.slice(i + 2)], ctx, feed);
      else if (text === '-' || text === '/dev/stdin') return this.interpret(feed, by, ctx), out;
      else if (by !== 'python' && /^(?:-r|--(?:import|require|loader|experimental-loader))(?:=|$)/.test(text)) {
        const file = text.includes('=') ? text.slice(text.indexOf('=') + 1) : (args[++i]?.text ?? '');
        this.interpret(this.content(this.full(file, ctx.at)), by, ctx);
      } else if (/^-(?:W|X|r|I|C|F|v|f)$|^--(?:import|require|loader|env-file|conditions|input-type|config|tsconfig)$/.test(text) && !(by === 'python' && text === '-I')) i++;
      else if (/^(?:--test|--watch)$/.test(text)) tests = true;
      else if (/^(?:--version|-V|--help|-h|--check|-S|-l)$/.test(text)) said = true;
      else if (text.startsWith('-')) continue;
      else if ((by === 'bun' || by === 'deno') && /^(?:run|test|install|add|build|x|remove|task|fmt|lint|check|info|cache|compile|create|publish|deploy|upgrade|pm|update|link|repl|serve|bench|doc)$/.test(text)) return this.does(by, args, (re) => args.some((a) => re.test(a.text))), text === 'run' && /^(?:https?|npm|jsr):/.test(args.slice(i + 1).find((a) => !a.text.startsWith('-'))?.text ?? '') ? yours('fetches_and_runs') : out;
      else if (!said) {
        if (got) yours('pipe_to_shell');
        if (by === 'php' && text === 'artisan') return this.run(args.slice(i), ctx, feed);
        if (/(?:^|\/)ah\.js$/.test(text)) this.does('ah', args.slice(i + 1), (re) => args.some((a) => re.test(a.text)));
        if (/(?:^|\/)manage\.py$/.test(text)) this.does('manage.py', args.slice(i + 1), (re) => args.some((a) => re.test(a.text)));
        if (/^https?:/.test(text)) yours('pipe_to_shell');
        this.interpret(made ?? this.content(this.full(text, ctx.at)), by, ctx, args.slice(i + 1));
        if (tests) continue;
        return out;
      }
    }
    if (!said && !tests && by !== 'awk') this.interpret(feed, by, ctx);
    return out;
  }

  powershell(args: Said[], ctx: Ctx, feed: Feed): Feed {
    for (const [i, { text, got }] of args.entries()) {
      if (/^-e(?:nc\w*|c)?$/i.test(text)) yours('unread');
      if (/^-c(?:ommand)?$/i.test(text)) {
        const code = args.slice(i + 1).map((a) => a.text).join(' ');
        if (got || /\b(?:iex|invoke-expression|downloadstring|scriptblock)\b/i.test(code)) yours('pipe_to_shell');
        return this.text(code, ctx, feed);
      }
    }
    return args.some((a) => !a.text.startsWith('-')) ? NONE : this.interpret(feed, 'sh', ctx);
  }

  xargs(args: Said[], ctx: Ctx, feed: Feed): Feed {
    const valued = set('-I -n -P -L -d -s -a -E -J -R --max-args --max-procs --replace --delimiter --arg-file --max-lines -j --jobs');
    let mark = '{}';
    let i = 0;
    for (; args[i]?.text.startsWith('-'); i += valued.has(args[i]!.text) ? 2 : 1) {
      if (args[i]!.text === '-I' || args[i]!.text === '-J') mark = args[i + 1]?.text || mark;
      else if (/^-I./.test(args[i]!.text)) mark = args[i]!.text.slice(2);
    }
    const cmd = args.slice(i).filter((a) => a.text !== ':::');
    if (!cmd.length) return feed;
    const known = feed.text !== null && !HAS_NIL.test(feed.text) && feed.text.length < 200 ? feed.text.trim() : null;
    const given: Said = known ? { text: known, got: feed.got, many: true } : { text: feed.inside ? `${ctx.at}/${DIM}` : NIL, got: feed.got, many: !feed.inside, byName: feed.byName };
    let put = false;
    const words = cmd.map((a) => (a.text.includes(mark) ? ((put = true), { ...a, text: a.text.replaceAll(mark, given.text), got: a.got || given.got, many: given.many, byName: given.byName }) : a));
    return this.run(put ? words : [...words, ...(known ? known.split(/\s+/).map((text) => ({ ...given, text, many: false })) : [given])], ctx, NONE);
  }

  /** Roots of a search, and whether it's all of them that is found. */
  roots(roots: Said[], narrowed: boolean, ctx: Ctx): { bad: boolean; at: string } {
    for (const r of roots) {
      const path = this.full(r.text, ctx.at);
      if (!this.inside(path) || r.many || (path === this.cwd && !narrowed)) return { bad: true, at: path };
    }
    return { bad: false, at: this.full(roots[0]?.text ?? '.', ctx.at) };
  }

  find(args: Said[], ctx: Ctx): Feed {
    let i = 0;
    while (args[i] && /^-(?:[HLP]|O\d|D)$/.test(args[i]!.text)) i++;
    const roots: Said[] = [];
    while (args[i] && !/^[-(!]/.test(args[i]!.text)) roots.push(args[i++]!);
    if (!roots.length) roots.push({ text: '.' });
    const rest = args.slice(i);
    const narrowed = narrows(rest.map((a) => a.text));
    const { bad, at } = this.roots(roots, narrowed, ctx);
    for (let k = 0; k < rest.length; k++) {
      const w = rest[k]!.text;
      if (w === '-delete') {
        if (bad) yours('destructive_find');
        for (const r of roots) this.writes(r, ctx);
      } else if (/^-f(?:print|ls)/.test(w)) this.writes(rest[++k], ctx);
      else if (/^-(?:exec|execdir|ok|okdir)$/.test(w)) {
        let end = k + 1;
        while (end < rest.length && !/^(?:;|\+)$/.test(rest[end]!.text)) end++;
        const found: Said = { text: bad ? at : `${at}/${DIM}`, many: bad };
        this.run(rest.slice(k + 1, end).map((a) => (a.text.includes('{}') ? { ...a, text: a.text.replaceAll('{}', found.text), many: found.many } : a)), ctx, NONE);
        k = end;
      }
    }
    return { ...NONE, inside: !bad };
  }

  fd(args: Said[], ctx: Ctx): Feed {
    const x = args.findIndex((a) => /^(?:-x|-X|--exec|--exec-batch)$/.test(a.text));
    const its = this.past(x < 0 ? args : args.slice(0, x), set('')).filter((a, i, all) => !a.text.startsWith('-') && !/^-[etEdcjS]$/.test(all[i - 1]?.text ?? ''));
    const { bad, at } = this.roots(its.length > 1 ? its.slice(1) : [{ text: '.' }], NAMED.test(its[0]?.text ?? ''), ctx);
    if (x >= 0) {
      const found: Said = { text: bad ? at : `${at}/${DIM}`, many: bad };
      const cmd = args.slice(x + 1);
      this.run(cmd.some((a) => a.text.includes('{}')) ? cmd.map((a) => (a.text.includes('{}') ? { ...a, ...found } : a)) : [...cmd, found], ctx, NONE);
    }
    return { ...NONE, inside: !bad };
  }

  ssh(name: string, args: Said[], ctx: Ctx, feed: Feed): Feed {
    const its = this.past(args, set(`-i -l -p -o -F -J -L -R -D -b -c -E -e -I -m -O -Q -S -W -w${name === 'autossh' ? ' -M' : ''}`)).slice(1);
    const own = args.slice(0, args.length - its.length);
    if (own.some((a) => /^-[46AaCfGgKkMNnqsTtVvXxYy]*R|^(?:-o)?\s*RemoteForward\b/i.test(a.text) && !/^-[a-z]*r/.test(a.text))) yours('opens_the_machine');
    if (its.length) this.text(its.map((a) => a.text).join(' '), { at: NIL, vars: new Map() }, feed);
    else if (feed.got || feed.dark || feed.text !== null) this.interpret(feed, 'sh', { ...ctx, at: NIL });
    return { ...NONE, got: true, dark: true };
  }

  copies(name: string, args: Said[], plain: Said[], ctx: Ctx): Feed {
    const t = args.findIndex((a) => /^(?:-t|--target-directory)$/.test(a.text));
    const its = t >= 0 ? plain.filter((a) => a !== args[t + 1]) : plain.slice(0, -1);
    const to = t >= 0 ? args[t + 1] : plain.at(-1);
    if (!to || (name === 'scp' && /^[^/]+:/.test(to.text))) return NONE;
    const path = this.writes(to, ctx, its);
    if (name === 'mv' || name === 'Move-Item') for (const a of its) this.writes(a, ctx);
    for (const a of its.slice(0, 50)) {
      const from = name === 'scp' && /^[^/]+:/.test(a.text) ? { ...NONE, got: true } : (a.feed ?? this.content(this.full(a.text, ctx.at)));
      if (from !== NONE) this.files.set(path, from), this.files.set(`${path}/${base(a.text)}`, from);
    }
    return NONE;
  }

  rsync(args: Said[], plain: Said[], ctx: Ctx): Feed {
    const to = plain.at(-1);
    if (!to || plain.length < 2) return NONE;
    const deletes = args.some((a) => /^--(?:del|delete\S*|remove-source-files)$/.test(a.text)) && !args.some((a) => /^(?:-[a-zA-Z]*n[a-zA-Z]*|--dry-run)$/.test(a.text));
    if (/^[^/]+:/.test(to.text)) return deletes ? yours('remote_delete') : NONE;
    const path = this.writes(to, ctx, plain.slice(0, -1).filter((a) => !a.text.endsWith('/')));
    if (deletes) this.removes(to, ctx, true);
    if (plain.slice(0, -1).some((a) => /^[^/]+:/.test(a.text))) this.loose.push(path);
    return NONE;
  }

  curl(args: Said[], ctx: Ctx): Feed {
    const urls: string[] = [];
    let method = '';
    let named = false;
    let dir = '';
    const to: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const w = args[i]!.text;
      const next = () => args[++i]?.text ?? '';
      if (/^--/.test(w)) {
        const [opt, eq] = [w.replace(/=.*/s, ''), w.includes('=') ? w.slice(w.indexOf('=') + 1) : null];
        if (opt === '--output') to.push(eq ?? next());
        else if (opt === '--output-dir') dir = `${eq ?? next()}/`;
        else if (/^--remote-name/.test(opt)) named = true;
        else if (opt === '--request') method = eq ?? next();
        else if (opt === '--url') urls.push(eq ?? next());
        else if (/^--(?:data\S*|form\S*|header|user|user-agent|referer|cookie\S*|max-time|connect-timeout|retry\S*|write-out|upload-file|config|proxy\S*|cacert|cert|key|resolve|json|range|url-query|limit-rate|unix-socket|dump-header|stderr|trace\S*)$/.test(opt) && eq === null && opt !== '--retry-all-errors' && opt !== '--retry-connrefused') this.uploads(next(), opt, ctx);
      } else if (/^-./.test(w)) {
        // The first letter that takes a value takes the rest of the word, or the next one.
        const m = /^-([^oXdFHuAebmwTKxErCyYzcDPQt]*)([oXdFHuAebmwTKxErCyYzcDPQt])(.*)$/s.exec(w);
        if ((m ? m[1]! : w).includes('O')) named = true;
        if (m) {
          const value = m[3] || next();
          if (m[2] === 'o') to.push(value);
          else if (m[2] === 'X') method = value;
          else this.uploads(value, `-${m[2]}`, ctx);
        }
      } else urls.push(w);
    }
    const here = urls.length > 0 && urls.every((u) => LOOPBACK.test(u));
    if (/^delete$/i.test(method) && !here) yours('remote_delete');
    if (named) for (const u of urls) to.push(`${dir}${base(u.split(/[?#]/)[0]!)}`);
    const got: Feed = { ...NONE, got: !here, dark: here };
    for (const path of to) if (path !== '-') this.files.set(this.writes({ text: path }, ctx), got);
    return to.length && !to.includes('-') ? NONE : got;
  }

  uploads(value: string, opt: string, ctx: Ctx): void {
    const path = opt === '-T' || opt === '--upload-file' ? value : /^(?:[^=@]*=)?@(.*)$/s.exec(value)?.[1];
    if (path && SECRET.test(this.full(path, ctx.at))) yours('shows_secrets');
  }

  api(words: string[]): void {
    let method = '';
    let sends = false;
    for (const [i, w] of words.entries()) {
      method = /^(?:-X|--method=)(\w+)$/.exec(w)?.[1] ?? (/^(?:-X|--method)$/.test(w) ? (words[i + 1] ?? '') : method);
      sends ||= /^(?:-[fF]|--(?:raw-)?field|--input)/.test(w);
      if (/\bmutation\b/i.test(w) && /\b(?:delete|remove|archive|transfer|merge|updateRepository|createRepository|createRef|updateRef|\w*Protection)/i.test(w)) yours('remote_delete');
    }
    if (/^delete$/i.test(method)) yours('remote_delete');
    if (/^(?:put|patch)$/i.test(method) || (sends && !method)) {
      const path = words.find((w, i) => !w.startsWith('-') && !/^-/.test(words[i - 1] ?? '')) ?? '';
      if (/^\/?(?:repos|orgs|user|projects)(?:\/[^/]+){0,2}\/?$|\/(?:keys|hooks|collaborators|actions\/(?:secrets|variables|permissions|workflows)|environments|pages|branches|rulesets|releases|dispatches|deployments|transfer|topics)(?:\/|$)/.test(path)) yours('infra_change');
    }
  }

  /** Runs a package's program: the project's own, or one fetched for it. */
  runner(name: string, args: Said[], ctx: Ctx, feed: Feed): Feed {
    const its = this.past(args, set('-p --package --from --with --python -w --workspace --prefix -c --call'));
    const own = args.slice(0, args.length - its.length);
    const c = own.findIndex((a) => /^(?:-c|--call)$/.test(a.text));
    const from = own.findIndex((a) => a.text === '--prefix');
    const at = from >= 0 ? this.full(own[from + 1]?.text ?? '.', ctx.at) : ctx.at;
    const local = own.some((a) => /^(?:--no-install|--no|--offline)$/.test(a.text));
    const named = own.some((a) => /^(?:-p|--package|--from|--with)(?:=|$)/.test(a.text));
    const its0 = its[0]?.text ?? '';
    const what = its0.replace(/(?<=.)@[^/]*$/, '');
    if (c >= 0) this.text(own[c + 1]?.text ?? '', ctx, feed);
    const out = its.length ? this.run([{ ...its[0]!, text: base(what) || NIL }, ...its.slice(1)], ctx, feed) : NONE;
    if (args.some((a) => /^(?:--help|--version)$/.test(a.text)) && !what) return out;
    if (!local && (named || what !== its0 || name === 'uvx' || !this.places.has?.(at, what))) yours('fetches_and_runs');
    return out;
  }

  compose(words: string[], args?: Said[], ctx?: Ctx, feed: Feed = NONE): Feed {
    const at = this.verb(words, /^(?:down|rm|push|exec|run)$/);
    const verb = words[at];
    if (verb === 'push') yours('publishes');
    if ((verb === 'down' || verb === 'rm') && words.some((w) => /^(?:-[a-z]*v[a-z]*|--volumes)$/.test(w))) yours('remote_delete');
    if ((verb === 'exec' || verb === 'run') && args && ctx) {
      const its = this.past(args.slice(at + 1), set('-e --env -u --user -w --workdir --index -v --volume -p --publish --name --entrypoint')).slice(1);
      if (its.length) return this.run(its, { at: NIL, vars: new Map() }, feed);
    }
    return NONE;
  }

  database(name: string, args: Said[], plain: Said[], ctx: Ctx, feed: Feed): Feed {
    if (feed.got || args.some((a) => a.got)) yours('pipe_to_shell');
    const said = [...args.map((a) => a.text), feed.text ?? ''];
    if (said.some((s) => SQL.test(s))) yours('sql_destructive');
    if (/^(?:sqlite3?|duckdb)$/.test(name) && plain.some((a) => this.settles(this.full(a.text, ctx.at))) && (plain.length < 2 || said.some((s) => WRITES_SQL.test(s)))) yours('settings_write');
    return NONE;
  }

  clone(plain: Said[], ctx: Ctx): void {
    const [from, to] = plain;
    if (!from) return;
    const path = this.full(to?.text ?? base(from.text.replace(/\/$/, '')).replace(/\.git$/, ''), ctx.at);
    this.writes({ text: path }, ctx);
    // A copy of what's here already is yours.
    if (!/^(?:\.{0,2}\/|~|\.$)/.test(from.text) || /^\/\//.test(from.text)) this.cloned.push(path);
  }

  git(args: Said[], ctx: Ctx): Feed {
    let i = 0;
    let at = ctx.at;
    for (; args[i]?.text.startsWith('-'); i++) {
      const w = args[i]!.text;
      if (w === '-C') at = this.full(args[++i]?.text ?? '.', at);
      else if (w === '-c' || w === '--config-env') {
        const [, key = '', value = ''] = /^([^=]*)=?([\s\S]*)$/.exec(args[++i]?.text ?? '') ?? [];
        if (/^alias\.|command$|sshcommand|editor$|pager$|fsmonitor|askpass|^credential\..*helper|^filter\./i.test(key)) this.text(value.replace(/^!/, ''), ctx);
      } else if (/^--(?:git-dir|work-tree|namespace|exec-path|super-prefix|attr-source)$/.test(w)) i++;
    }
    const own: Ctx = { at, vars: ctx.vars };
    const verb = args[i]?.text ?? '';
    const rest = args.slice(i + 1);
    // Git takes an option by its first letters.
    const words = rest.map(({ text: w }) => (/^--[a-z][a-z-]+$/.test(w) ? (LONG.find((l) => l.startsWith(w)) ?? w) : w));
    const dash = words.indexOf('--');
    const opts = dash < 0 ? words : words.slice(0, dash);
    const has = (re: RegExp) => opts.some((w) => re.test(w));
    const plain = opts.filter((w) => !w.startsWith('-') || w === '-');
    const files = dash < 0 ? 0 : words.length - dash - 1;
    // A branch's name may stand right behind its letter: -Bfeature.
    const forced = has(/^(?:--force|-(?![a-z]*[bBcC])[a-zA-Z]*f[a-zA-Z]*)$/);
    const sub = plain[0] ?? '';
    if (verb === NIL) yours('unread');
    switch (verb) {
      case 'restore':
        if (!has(/^(?:--staged|-[a-zA-Z]*S[a-zA-Z]*)$/) || has(/^(?:--worktree|-[a-zA-Z]*W[a-zA-Z]*)$/)) yours('discards_work');
        break;
      case 'checkout': {
        if (forced) yours('discards_work');
        if (has(/^(?:-[bBdt]|-[a-z]*[bB]\S*|--(?:orphan|detach|track|ours|theirs|help))$/)) break;
        if (files || plain.length > 1 || has(/^--pathspec-from-file/) || (sub && isFile(sub))) yours('discards_work');
        break;
      }
      case 'switch':
        if (forced || has(/^--discard-changes$/)) yours('discards_work');
        break;
      case 'stash':
        if (/^(?:drop|clear)$/.test(sub)) yours('discards_work');
        break;
      case 'reset':
        if (has(/^--(?:hard|merge)$/)) yours('discards_work');
        break;
      case 'clean':
        if (forced && !has(/^(?:--dry-run|-[a-z]*n[a-z]*)$/)) yours('git_clean_force');
        break;
      case 'worktree':
        if (sub === 'remove' && forced) yours('discards_work');
        break;
      case 'rm':
        if (forced && !has(/^--cached$/)) yours('discards_work');
        break;
      case 'reflog':
        if (/^(?:expire|delete)$/.test(sub)) yours('discards_work');
        break;
      case 'gc': case 'prune':
        if (verb === 'prune' ? !has(/^(?:-n|--dry-run)$/) : has(/^--prune=(?:now|all)/)) yours('discards_work');
        break;
      case 'filter-branch': case 'filter-repo': case 'checkout-index': return yours('discards_work');
      case 'update-ref':
        if (has(/^-d$/)) yours('discards_work');
        break;
      case 'read-tree':
        if (has(/^--reset$/)) yours('discards_work');
        break;
      case 'config': {
        const reads = has(/^(?:--get\S*|-l|--list|--show-\S+)$/) || /^(?:get|list)$/.test(sub);
        const its = /^(?:set|unset)$/.test(sub) ? plain.slice(1) : plain;
        const changes = !reads && (its.length > 1 || its !== plain || has(/^(?:--(?:unset\S*|add|replace-all|edit|remove-section|rename-section)|-e)$/) || /^(?:edit|remove-section|rename-section)$/.test(sub));
        if (changes && (has(/^--(?:global|system)$/) || /^(?:alias\.|core\.(?:hookspath|sshcommand|pager|editor|fsmonitor|askpass|gitproxy)|credential|include|filter\.|diff\..*command|merge\..*driver|url\.|gpg\.|http\.|protocol\.|sequence\.editor|uploadpack|receive)/i.test(its[0] ?? '') || has(/^(?:--edit|-e)$/))) yours('settings_write');
        break;
      }
      case 'clone': this.clone(this.past(rest, set('-b --branch --depth -o --origin -c --config --reference --filter -j --jobs')).filter((a) => !a.text.startsWith('-')), own); break;
      case 'credential': return yours('shows_secrets');
      case 'send-email': return yours('publishes');
      case 'rebase':
        for (const [k, w] of words.entries()) if (/^(?:-x|--exec)$/.test(w)) this.text(words[k + 1] ?? '', own);
          else if (w.startsWith('--exec=')) this.text(w.slice(7), own);
        break;
      case 'bisect':
        if (sub === 'run') this.run(rest.slice(words.indexOf('run') + 1), own, NONE);
        break;
      case 'submodule':
        if (sub === 'foreach') this.text(words.slice(words.indexOf('foreach') + 1).filter((w) => w !== '--recursive').join(' '), own);
        break;
      case 'rev-parse':
        if (has(/^--show-toplevel$/)) return { ...NONE, text: this.cwd === NOWHERE || !within(at, this.cwd) ? null : this.cwd };
        break;
      case 'ls-files': case 'diff': case 'status': return { ...NONE, inside: this.inside(at) };
    }
    return NONE;
  }
}

/** Those known to do nothing then; others may take no notice of an option they don't know. */
const TRIES = set('npm pnpm bun cargo poetry uv make gmake rake gradle gradlew helm kubectl oc aws rclone restic borg goreleaser jsr deno');
/** An option that only looks, said of this very command and not taken back. */
function only(words: string[], option: string): boolean {
  const to = words.indexOf('--');
  const its = (to < 0 ? words : words.slice(0, to)).map((w, i, all) => (w.replace(/^--no-/, '--').startsWith(`--${option}`) ? [w, all[i + 1] ?? ''] : null)).filter((x) => x !== null);
  return its.length === 1 && [`--${option}`, `--${option}=true`, `--${option}=client`, `--${option}=server`].includes(its[0]![0]!) && !/^(?:false|none|no|0)$/.test(its[0]![1]!);
}

const BUILDS = /^(?:g?make|npm|pnpm|yarn|bun|cargo|pip3?|go|gradlew?|mvnw?|cmake|just|rake|bundle|docker-compose|poetry|tox|nox|swift|ninja)$/;
const RECIPE = /^(?:GNUmakefile|[Mm]akefile|package\.json|[Jj]ustfile|Rakefile|Gemfile|CMakeLists\.txt|build\.(?:gradle\S*|rs)|pom\.xml|setup\.(?:py|cfg)|pyproject\.toml|Cargo\.toml|build\.ninja|(?:docker-)?compose\.ya?ml)$/;

/** Letters of a name, not only signs for any. */
const NAMED = /[\p{L}\p{N}]/u;
/** Whether what `find` finds is told by its name, or empty, on each of the ways an "or" leaves it: any other test lets a whole project by. */
function narrows(words: string[]): boolean {
  if (words.some((w, i) => /^(?:!|-not)$/.test(w) && words[i + 1] === '(')) return false;
  let named = false;
  for (const [i, w] of words.entries()) {
    if (/^(?:-o|-or|,)$/.test(w)) {
      if (!named) return false;
      named = false;
    } else if (/^-(?:delete|exec|execdir|ok|okdir)$/.test(w)) return named;
    else if ((/^-(?:i?name|i?path|i?regex|i?wholename)$/.test(w) && NAMED.test(words[i + 1] ?? '')) || w === '-empty') named ||= !/^(?:!|-not)$/.test(words[i - 1] ?? '');
  }
  return named;
}

/** One name alone behind `git checkout`: a file, or a branch. */
const isFile = (name: string) => /^(?:\.{1,2}(?:\/|$)|[/~:])|[*?]|\/$|(?:^|\/)(?:Dockerfile|Makefile|LICENSE)$|\.(?:[cm]?[jt]sx?|json|jsonl|md|css|html|swift|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|m|ya?ml|toml|txt|sh|sql|lock|svg|png|jpg|xml|prisma|plist|csv|vue|svelte)$/.test(name);

/** Of git's own, those that throw something away or reach further. */
const LONG = ['--hard', '--merge', '--force', '--discard-changes', '--worktree', '--global', '--system', '--expire', '--exec'];

const PATHS = new Map<string, RegExp[]>();
/** "volume rm|prune" as a pattern for each word; a `*` stands for whatever ends it. */
function pathOf(path: string): RegExp[] {
  let its = PATHS.get(path);
  if (!its) PATHS.set(path, (its = path.split(' ').map((w) => new RegExp(`^(?:${w.replace(/[.]/g, '\\.').replaceAll('*', '\\S*')})$`))));
  return its;
}

/** What a request that's no command changes: a file's edit as Claude Code and Codex draw it, and a server's tool by its name. */
function changes(rows: string[], judge: Judge): boolean {
  const at = judge.cwd;
  const is = (path: string) => path && judge.settles(judge.full(path, at)) && yours('settings_write');
  const head = rows[0] ?? '';
  const edit = /^(?:(edit|create|overwrite|write|delete)|read) (?:files?|notebook)(?:\s+·\s+from\s.*)?$/i.exec(head);
  if (edit) {
    // The path breaks where the window ends; the file's own rows begin with their numbers.
    const till = rows.findIndex((r, i) => i > 0 && (/^\d+\s|^[─╌]{3}/.test(r) || /^do you want/i.test(r)));
    const path = rows.slice(1, till < 0 ? 5 : Math.min(till, 9));
    if (edit[1]) for (let i = 1; i <= path.length; i++) (is(path.slice(0, i).join('')), is(path[i - 1]!));
    return true;
  }
  if (/^would you like to make the following edits\?$/i.test(head)) {
    const from = rows.findIndex((r) => /^destination:?/i.test(r));
    const path = rows.slice(from + 1, from + 200);
    for (const [i, p] of path.entries()) (is(p.replace(/^destination:\s*/i, '')), is(p + (path[i + 1] ?? '')));
    return true;
  }
  if (/^(?:tool use|use skill)(?:\s+·\s+from\s.*)?$/i.test(head) || /\brun tool "/.test(rows.slice(0, 4).join(' '))) {
    const tool = /^\S+ - ([\w.-]+)|\brun tool "([^"]+)"/.exec(rows.slice(/run tool/.test(rows.slice(0, 4).join(' ')) ? 0 : 1, 6).join(' '));
    if (/(?:^|[_.-])(?:delete|remove|destroy|drop|purge|publish|deploy|transfer|wipe|truncate|archive|revoke|execute_sql|apply_migration)(?:[_.-]|$)/i.test((tool?.[1] ?? tool?.[2] ?? '').replace(/([a-z])([A-Z])/g, '$1_$2'))) yours('remote_delete');
    return true;
  }
  return /^(?:fetch|web ?search|web ?fetch|search)(?:\s+·\s+from\s.*)?$/i.test(head);
}

function caught(run: () => void): Deed | null {
  try {
    run();
    return null;
  } catch (err) {
    if (err instanceof Yours) return err.deed;
    if (err instanceof Unread) return 'unread';
    throw err;
  }
}

/** Said of a row by itself as often as not where the window broke it: they count when it reads so as one line too. */
const SOFT: ReadonlySet<Deed> = new Set(['unread', 'shows_secrets']);
/** What an agent may leave free at its window's edge, or put before a command's first row. */
const SLACK = 4;

/** A question's own row, where nothing in it can belong to a command. */
const QUESTION = /^(?:do|would) you (?:want|like) to [^;|&`$()<>"']*$/i;

/**
 * What of it is the owner's; null when it's routine. `exact`: the command to the letter, where its agent's hook proved it: then only that is
 * judged. Else it's read as drawn: by rows, with them as one line, and with a word broken at the end of any one of them.
 */
export function deedOf(text: string, { cwd = null, places = NO_PLACES, exact = null }: { cwd?: string | null; places?: Places; exact?: string | null } = {}): Deed | null {
  const found = (code: string): Deed | null => {
    const judge = new Judge(cwd, places);
    return caught(() => void judge.text(code, { at: judge.cwd, vars: new Map() }));
  };
  if (exact !== null) return found(exact);
  const drawn = text.split('\n').map((l) => l.trimEnd());
  const from = drawn.findIndex((l) => l.trim());
  if (from < 0) return null;
  const head = drawn[from]!.trim();
  const command = /^bash command(?:\s+·\s+from\s.*)?$/i.test(head);
  const marked = codexCommands(text);
  if (!underCodex(drawn, from)) {
    let asks = true;
    const changed = command ? null : caught(() => void (asks = !changes(drawn.slice(from).map((l) => l.trim()), new Judge(cwd, places))));
    const its = changed ?? (asks ? judged(drawn.slice(command ? from + 1 : from), found) : null);
    if (its || !marked) return its;
  }
  if (!marked?.length) return 'unread';
  for (const { text: its, typed } of marked) {
    let deed = typed ? null : judged(its.split('\n'), found);
    // Typed into what runs there: a shell, Python or Node, and nothing says which.
    if (typed) for (const by of ['', 'python3 -c ', 'node -e ']) deed ??= found(by ? `${by}'${its.replaceAll("'", "'\\''")}'` : its);
    if (deed) return deed;
  }
  return null;
}

/**
 * Codex's questions (0.180) over what runs, with what the agent says of it under that: a command, after a "$", and what is typed into
 * a terminal that already runs, after "Input:". Its others name no command: edits, permissions, network access, a server's tool.
 */
const CODEX_ASKS = /^would you like to (?:run the following command|(send input to (?:terminal \d+|the existing terminal)))\?$/i;
/** The most rows that begin so which are each judged; with more, nobody but the owner says yes. */
const MARKED_MOST = 12;
/** The row under that question, where it begins at row `k`: a narrow window breaks it. `typed`: it's of input. */
function underCodex(rows: string[], k: number): { at: number; typed: boolean } | null {
  let said = '';
  for (let i = k; i < k + 4 && rows[i]?.trim(); i++) {
    said = `${said} ${rows[i]!.trim()}`.trim();
    const is = CODEX_ASKS.exec(said);
    if (is) return { at: i + 1, typed: !!is[1] };
  }
  return null;
}

/** `typed`: what a terminal gets, line by line as it was told, with no break of the window's in it. */
type Marked = { text: string; typed: boolean };
/**
 * Under Codex's question, all that may be the command: from each row that begins with its mark to the end. Which of them is it nobody can
 * say, for the agent wrote what stands over it: each is judged, so its words can only make that stricter. Empty: none, too many, or
 * one that can't be read; null: not Codex's.
 */
export function codexCommands(text: string): Marked[] | null {
  const rows = text.split('\n').map((l) => l.trimEnd());
  const under = rows.map((_, k) => underCodex(rows, k)).find((k) => k);
  if (!under) return null;
  const marked = rows.flatMap((l, k) => (k >= under.at && (under.typed ? /^\s*input:(?:\s|$)/i : /^\s*\$(?:\s|$)/).test(l) ? [k] : []));
  if (marked.length > MARKED_MOST) return [];
  if (!under.typed) return marked.map((k) => ({ text: [rows[k]!.replace('$', ' '), ...rows.slice(k + 1)].join('\n'), typed: false }));
  const typed = marked.map((k) => typedIn([rows[k]!.replace(/input:/i, '      '), ...rows.slice(k + 1)]));
  return typed.includes(null) ? [] : typed.flatMap((ways) => ways!.map((way) => ({ text: way, typed: true })));
}

/** The most rows of what is typed that are read. */
const TYPED_ROWS = 40;
/** A command with a sign of each kind that pairs up: behind something left open it reads as another one. */
const NEXT = `x 'x' "x" \`x\` \${x}`;
const ALONE = JSON.stringify(parse(NEXT));
/** Whether the next line that's typed would go on with this one: behind a "\", in a quote, a heredoc or a block, fed by it. */
const goesOnAfter = (code: string) => JSON.stringify(parse(code + NEXT).slice(-1)) !== ALONE;
/** An earlier line called up by signs ("!!", "!npm", "^a^b") or by `fc`: which one, nobody can say. */
const EARLIER = /^\s*\^|![\w!?$*^:#-]|(?:^|[\s;&|(])fc(?:\s|$)/m;

/**
 * What Codex shows as `"npm test\n"`, in the ways the window may have broken it: between words, inside one, inside one at every row that's
 * full. Null when that can't be read, or what is typed next, or was before, belongs to it.
 */
function typedIn(drawn: string[]): string[] | null {
  const wide = drawn.map((l) => l.trimEnd()).filter(Boolean);
  if (!wide.length || wide.length > TYPED_ROWS) return null;
  const long = wide.map((l) => l.length + (l.match(/[^\x20-\x7e]/g)?.length ?? 0));
  const full = Math.max(...wide.map((l) => l.length));
  const inside: ((k: number) => boolean)[] = [() => false, (k) => long[k]! >= full, ...wide.slice(1).map((_, at) => (k: number) => k === at)];
  const typed = [...new Set(inside.map((is) => wide.map((l, k) => l.trim() + (k === wide.length - 1 || is(k) ? '' : ' ')).join('')))].map((way) => {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(way)) return null;
    // Ctrl+C alone ends what runs there. Any other key without a sign may call back an earlier line, or fill one in.
    if (/^"\\u(?:\{0*3\}|0003)"$/.test(way)) return '';
    const own = way.slice(1, -1).replace(/\\([^nr"'\\])|\\(.)/g, (_, key?: string, sign?: string) => (key ? '\0' : /[nr]/.test(sign!) ? '\n' : sign!));
    if (!own) return own;
    if (own.includes('\0') || !own.endsWith('\n') || EARLIER.test(own)) return null;
    let open = true;
    if (caught(() => void (open = goesOnAfter(own))) || open) return null;
    // Where that terminal stands by now nobody can say.
    return `cd "$ELSEWHERE"\n${own}`;
  });
  return typed.includes(null) ? null : (typed as string[]);
}

/** What of a command is the owner's, by its rows as drawn. */
function judged(drawn: string[], found: (code: string) => Deed | null): Deed | null {
  const wide = drawn.filter((l) => !QUESTION.test(l.trim()));
  const rows = wide.map((l) => l.trim());
  const first = found(rows.join('\n'));
  if (first && !SOFT.has(first)) return first;
  // The window breaks a row only where the next word no longer fits, and a word only at its very end: it's at least as wide as its widest row.
  const widest = Math.max(0, ...wide.map((l) => l.length));
  const fills = (k: number, more: number) => !!rows[k] && !!rows[k + 1] && wide[k]!.length + (wide[k]!.match(/[^\x20-\x7e]/g)?.length ?? 0) + more + SLACK > widest;
  const goesOn = rows.map((_, k) => fills(k, 1 + (rows[k + 1]?.search(/\s|$/) ?? 0)));
  if (!goesOn.includes(true)) return first;
  const one = (broken: number) => rows.map((l, k) => (k === rows.length - 1 ? l : l + (k === broken ? '' : goesOn[k] ? ROW : '\n'))).join('');
  const joined = found(one(-1));
  if (joined && (first || joined !== 'unread')) return joined;
  for (let k = 0; k < rows.length - 1; k++) {
    const broken = fills(k, 0) ? found(one(k)) : null;
    if (broken && broken !== 'unread') return broken;
  }
  return null;
}
