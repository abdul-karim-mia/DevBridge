/** Browser-only OAuth presentation. All state and callback URLs come from the validated OAuth server. */
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { assets } from '../ui/icon-assets';

type Profile = 'chatgpt' | 'claude' | 'gemini' | 'token';
type View =
  | { state: 'waiting'; profile: Profile; name: string; comparison: string; poll: string }
  | { state: 'approved' | 'denied'; profile: Profile; name: string; callback: string }
  | { state: 'expired' };
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const bridge =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"><path d="M3 18V8m18 10V8M3 12h18M7 12V8a5 5 0 0 1 10 0v4M7 12v6m10-6v6"/></svg>';
const icon = (profile?: Profile) => {
  const asset = assets[profile && profile !== 'token' ? profile : 'Agents'];
  return (
    '<svg aria-hidden="true" viewBox="0 0 ' +
    asset.width +
    ' ' +
    asset.height +
    '" fill="currentColor">' +
    asset.body +
    '</svg>'
  );
};
const shield =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 20 6v6c0 5-4 8-8 9-4-1-8-4-8-9V6l8-3Z"/><path d="m9 12 2 2 4-4"/></svg>';
const stateIcon = (state: View['state']) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="' +
  (state === 'approved'
    ? 'm8 12 3 3 5-6'
    : state === 'denied'
      ? 'm9 9 6 6m0-6-6 6'
      : 'M12 7v5l3 2') +
  '"/></svg>';
const styles = `
:root{color-scheme:light dark;--bg:#f3f6f8;--surface:#fff;--panel:#f4f7f9;--cell:#e7edf1;--ink:#172431;--muted:#536575;--line:#d1dce4;--accent:#156789;--accentbg:#e5f3f9;--good:#197249;--bad:#b43838;--warn:#8a600d;--shadow:0 18px 60px #19394a12}
@media(prefers-color-scheme:dark){:root{--bg:#14181c;--surface:#1e2429;--panel:#161c21;--cell:#283139;--ink:#eef4f8;--muted:#acbac5;--line:#38444e;--accent:#79c9e7;--accentbg:#203741;--good:#68dba2;--bad:#ff9292;--warn:#efc675;--shadow:0 18px 60px #0004}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px 16px;font:14px/1.55 system-ui,sans-serif;background:var(--bg);color:var(--ink)}.shell{width:min(100%,440px);display:grid;gap:20px}header{display:flex;align-items:center;justify-content:center;gap:9px;font-size:19px;font-weight:700;letter-spacing:-.03em}header svg{width:29px;height:29px;color:var(--accent)}main{border:1px solid var(--line);background:var(--surface);border-radius:18px;padding:clamp(18px,6vw,30px);box-shadow:var(--shadow);display:grid;gap:23px;min-width:0}
.connection{display:flex;justify-content:center;align-items:center;gap:8px}.endpoint{width:62px;height:62px;display:grid;place-items:center;border:1px solid var(--line);border-radius:15px;background:var(--panel)}.endpoint svg{width:34px;height:34px}.endpoint.local{color:var(--accent);background:var(--accentbg)}.connector{position:relative;width:76px;display:grid;place-items:center;color:var(--accent)}.connector:before{content:"";position:absolute;left:0;right:0;top:50%;border-top:2px dashed var(--line)}.connector svg{position:relative;width:27px;height:27px;background:var(--surface);padding:3px}.intro{text-align:center;display:grid;gap:7px}h1{font-size:clamp(22px,5vw,27px);line-height:1.25;margin:0;letter-spacing:-.035em}p{margin:0;color:var(--muted);overflow-wrap:anywhere}.eyebrow{font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--accent)}.profile{font-size:12px;color:var(--muted)}.code{display:grid;gap:12px;text-align:center;padding:17px 12px 12px;background:var(--panel);border:1px solid var(--line);border-radius:12px;min-width:0}.code-label{font-size:10px;text-transform:uppercase;letter-spacing:.11em;color:var(--muted);font-weight:700}.digits{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:4px;font:700 clamp(15px,4.5vw,25px)/1.25 ui-monospace,SFMono-Regular,Consolas,monospace;user-select:all}.digits span{display:grid;place-items:center;min-width:0;min-height:38px;border-radius:6px;background:var(--cell);padding:6px 0}.copy{margin:auto;display:inline-flex;align-items:center;justify-content:center;gap:5px;border:0;background:transparent;color:var(--accent);font:600 12px system-ui;cursor:pointer;padding:7px 12px;border-radius:6px}.copy:hover{background:var(--accentbg)}.copy:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.copy[hidden]{display:none}.steps{display:grid;gap:13px;list-style:none;margin:0;padding:0}.steps li{display:grid;grid-template-columns:26px 1fr;gap:10px;align-items:start}.step{width:26px;height:26px;display:grid;place-items:center;background:var(--accentbg);color:var(--accent);border-radius:50%;font-size:12px;font-weight:700}.steps strong{font-size:13px}.steps p{font-size:12px;margin-top:2px}.status{display:flex;align-items:center;justify-content:center;gap:9px;border-top:1px solid var(--line);padding-top:17px;color:var(--muted);font-size:12px;text-align:center}.dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--accent)}.terminal{display:grid;justify-items:center;gap:16px;padding:5px 0}.terminal svg{width:58px;height:58px;color:var(--warn)}.approved .terminal svg{color:var(--good)}.denied .terminal svg{color:var(--bad)}.continue{display:block;color:var(--accent);font-weight:650;text-align:center;text-decoration:underline;text-underline-offset:4px;padding:8px}.footer{display:flex;align-items:center;justify-content:center;gap:7px;color:var(--muted);font-size:11px;text-align:center}.footer svg{width:16px;height:16px;flex:none}
@media(prefers-reduced-motion:no-preference){.waiting .dot{animation:pulse 1.5s ease-in-out infinite}.waiting .connector svg{animation:pulse 2s ease-in-out infinite}.approved .terminal svg{animation:arrive .3s ease-out both}@keyframes pulse{50%{opacity:.45}}@keyframes arrive{from{opacity:0;transform:scale(.85)}to{opacity:1;transform:scale(1)}}}
@media(max-width:340px){body{padding:14px 10px}main{padding:16px;gap:18px}.code{padding:12px 7px}.digits{gap:3px}.digits span{min-height:32px}.endpoint{width:54px;height:54px}}
`;
export function oauthPage(view: View, nonce: string) {
  const waiting = view.state === 'waiting';
  const title = waiting
    ? 'Connect to DevBridge'
    : view.state === 'approved'
      ? 'Connection authorized'
      : view.state === 'denied'
        ? 'Connection denied'
        : 'Authorization expired';
  const refresh =
    view.state === 'waiting'
      ? '2;url=' + view.poll
      : view.state === 'expired'
        ? ''
        : '1;url=' + view.callback;
  const connection =
    view.state === 'expired'
      ? ''
      : '<div class="connection"><div class="endpoint">' +
        icon(view.profile) +
        '</div><div class="connector">' +
        shield +
        '</div><div class="endpoint local">' +
        bridge +
        '</div></div>';
  const detail = waiting
    ? 'Review the connection request in your local VS Code window.'
    : view.state === 'approved'
      ? 'Local approval received. Returning to your agent.'
      : view.state === 'denied'
        ? 'This request was not authorized. Returning to your agent.'
        : 'Start a new Connect agent request in DevBridge.';
  const name =
    view.state === 'expired'
      ? ''
      : '<p class="profile">Requested client: <strong>' + escape(view.name) + '</strong></p>';
  const code =
    view.state === 'waiting'
      ? '<section class="code" aria-label="Verification code"><span class="code-label">Verification code</span><strong class="digits" id="verification-code" aria-label="' +
        escape(view.comparison) +
        '">' +
        [...view.comparison]
          .map((c) => '<span aria-hidden="true">' + escape(c) + '</span>')
          .join('') +
        '</strong><button class="copy" id="copy-code" type="button" hidden>Copy code</button></section><ol class="steps"><li><span class="step" aria-hidden="true">1</span><div><strong>Return to VS Code</strong><p>Find the DevBridge authorization request.</p></div></li><li><span class="step" aria-hidden="true">2</span><div><strong>Verify and approve</strong><p>Only approve if the codes match and the requested permissions are correct.</p></div></li></ol><div class="status" role="status"><span class="dot" aria-hidden="true"></span>Waiting for local approval · updates automatically</div>'
      : '<div class="terminal" role="status">' +
        stateIcon(view.state) +
        (view.state === 'expired'
          ? ''
          : '<a class="continue" href="' + escape(view.callback) + '">Continue to your agent</a>') +
        '</div>';
  const script = waiting
    ? '<script nonce="' +
      escape(nonce) +
      '">(()=>{const b=document.getElementById("copy-code"),c=document.getElementById("verification-code");b.hidden=false;b.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(c.textContent);b.textContent="Copied"}catch{const range=document.createRange();range.selectNodeContents(c);const selection=window.getSelection();if(selection){selection.removeAllRanges();selection.addRange(range)}b.textContent="Code selected — copy manually"}})})();</script>'
    : '';
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escape(title) +
    ' · DevBridge</title>' +
    (refresh ? '<meta http-equiv="refresh" content="' + escape(refresh) + '">' : '') +
    '<style nonce="' +
    escape(nonce) +
    '">' +
    styles +
    '</style></head><body class="' +
    view.state +
    '"><div class="shell"><header>' +
    bridge +
    'DevBridge</header><main>' +
    connection +
    '<div class="intro"><span class="eyebrow">Secure connection</span><h1>' +
    escape(title) +
    '</h1>' +
    name +
    '<p>' +
    escape(detail) +
    '</p></div>' +
    code +
    '</main><footer class="footer">' +
    shield +
    'Local approval · Permission controlled · No telemetry</footer></div>' +
    script +
    '</body></html>'
  );
}
export function sendOAuthPage(res: ServerResponse, view: View) {
  const nonce = randomBytes(18).toString('base64');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'nonce-" +
      nonce +
      "'; script-src " +
      (view.state === 'waiting' ? "'nonce-" + nonce + "'" : "'none'") +
      "; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  });
  res.end(oauthPage(view, nonce));
}
