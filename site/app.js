// Live GitHub Star & npm version hydration (graceful fallback on rate-limit/offline)
const GH_REPO = 'vivekfyi/itiha';

async function hydrateBadges() {
  try {
    const res = await fetch(`https://api.github.com/repos/${GH_REPO}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.ok) {
      const data = await res.json();
      const stars = typeof data.stargazers_count === 'number' ? data.stargazers_count : null;
      if (stars !== null) {
        const formatted = stars >= 1000 ? `${(stars / 1000).toFixed(1)}k` : String(stars);
        document.querySelectorAll('[data-gh-stars]').forEach((el) => {
          el.textContent = formatted;
        });
      }
      const forks = typeof data.forks_count === 'number' ? data.forks_count : null;
      if (forks !== null) {
        document.querySelectorAll('[data-gh-forks]').forEach((el) => {
          el.textContent = String(forks);
        });
      }
    }
  } catch {
    // Keep graceful default label
  }

  try {
    const res = await fetch('https://registry.npmjs.org/itiha/latest');
    if (res.ok) {
      const pkg = await res.json();
      if (pkg && pkg.version) {
        document.querySelectorAll('[data-npm-version]').forEach((el) => {
          el.textContent = `v${pkg.version}`;
        });
      }
    }
  } catch {
    // Keep baked fallback version
  }
}

// Copy-to-clipboard buttons
function setupCopyButtons() {
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || '';
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.innerHTML;
        btn.classList.add('copied');
        btn.textContent = 'Copied!';
        setTimeout(() => {
          btn.classList.remove('copied');
          btn.innerHTML = orig;
        }, 1600);
      } catch {
        // Fallback selection
      }
    });
  });
}

// Interactive hero showcase tabs
function setupShowcaseTabs() {
  const tabs = document.querySelectorAll('.showcase-tab');
  const panels = document.querySelectorAll('[data-panel]');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.getAttribute('data-target');
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      panels.forEach((p) => {
        p.classList.toggle('hidden', p.getAttribute('data-panel') !== target);
      });
    });
  });
}

// Interactive 4-tier Cloud UI switcher
const TIER_CONTENT = {
  local: {
    pill: 'Tier 1 · Default',
    title: 'Local HTTP + SSE Server',
    desc: 'Pre-built React SPA bundled directly inside the npm package and served over 127.0.0.1:4321 with live Server-Sent Events whenever .itiha/ updates.',
    cmd: 'npx -y itiha ui --port 4321',
    note: 'Full read/write Board, Ledger, Vision, Global Pulse, DAG view, FTS5 search, and HITL Pause/Resume/Cancel controls.',
  },
  mcpapp: {
    pill: 'Tier 2 · Cloud Agent Chat',
    title: 'MCP Apps Sandboxed Iframe (ui://)',
    desc: 'The same SPA compiles into a single 89 KB gzipped HTML bundle served as ui://itiha/dashboard.html via @modelcontextprotocol/server v2. Cloud hosts supporting io.modelcontextprotocol/ui render it inline with zero open ports.',
    cmd: `# Tool call inside Claude / MCP Apps host:
open_dashboard({ "tab": "board" })
# Resource: ui://itiha/dashboard.html (text/html;profile=mcp-app)`,
    note: 'Communicates via window.postMessage JSON-RPC with strict CSP. Gracefully falls back to a concise Markdown summary on terminal clients.',
  },
  snapshot: {
    pill: 'Tier 3 · Portable Artifact',
    title: 'Self-Contained HTML Snapshot Export',
    desc: 'Exports a single offline HTML file embedding CSS, JS, and a secret-scrubbed read-only JSON snapshot. Passes an egress secret assertion before writing a single byte.',
    cmd: 'npx -y itiha ui --export .itiha/exports/dashboard.html',
    note: 'Attach as a GitHub Actions PR artifact, open in remote-agent preview panes, or host statically — zero Node install required to view.',
  },
  remote: {
    pill: 'Tier 4 · Remote IDE / VM',
    title: 'Token-Gated Port Forwarding',
    desc: 'Binds cleanly for GitHub Codespaces, devcontainers, and SSH port-forwarding with an auto-generated CSPRNG bearer token printed to stderr.',
    cmd: 'npx -y itiha ui --host 0.0.0.0 --port 4321 --token auto',
    note: 'Never exposed to the internet by default; explicit opt-in only.',
  },
};

function setupTierSwitcher() {
  const buttons = document.querySelectorAll('.tier-btn');
  const pillEl = document.getElementById('tier-pill');
  const titleEl = document.getElementById('tier-title');
  const descEl = document.getElementById('tier-desc');
  const cmdEl = document.getElementById('tier-cmd');
  const noteEl = document.getElementById('tier-note');
  const copyEl = document.getElementById('tier-copy');

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-tier');
      const info = TIER_CONTENT[key];
      if (!info) return;
      buttons.forEach((b) => b.classList.toggle('active', b === btn));
      pillEl.textContent = info.pill;
      titleEl.textContent = info.title;
      descEl.textContent = info.desc;
      cmdEl.textContent = info.cmd;
      noteEl.textContent = info.note;
      copyEl.setAttribute('data-copy', info.cmd);
    });
  });
}

hydrateBadges();
setupCopyButtons();
setupShowcaseTabs();
setupTierSwitcher();
