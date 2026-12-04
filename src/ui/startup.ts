/** Static first paint, before the webview script or host snapshot is ready. */
import { assets } from './icon-assets';
/** Critical CSS intentionally shipped in the first HTML response. No dependency on sidebar.css. */
export const startupStyles = `.startup { box-sizing:border-box; min-height:100vh; min-height:100dvh; display:flex; flex-direction:column; justify-content:center; align-items:center; gap:8px; padding:16px; text-align:center; color:var(--vscode-foreground,CanvasText); background:var(--vscode-sideBar-background,Canvas); font:13px/1.45 var(--vscode-font-family,system-ui); }
body:has(#app > .startup) { margin:0; background:var(--vscode-sideBar-background,Canvas); }
.startup h1 { margin:0; font-size:22px; line-height:1.2; letter-spacing:-.04em; font-weight:650; }
.startup p { margin:0; color:var(--vscode-descriptionForeground,CanvasText); font-size:11px; }
.startup-mark { width:64px; height:64px; color:var(--vscode-textLink-foreground,CanvasText); margin-bottom:4px; }
.startup-mark svg { display:block; width:64px; height:64px; }
.startup-progress { margin:10px 0 2px; width:min(100%,100px); height:3px; background:var(--vscode-panel-border,GrayText); border-radius:8px; overflow:hidden; }
.startup-progress span { display:block; height:100%; width:40%; background:var(--vscode-textLink-foreground,Highlight); border-radius:8px; }
.startup .startup-retry { width:auto; margin:3px 0; padding:6px 8px; border:1px solid var(--vscode-panel-border,GrayText); border-radius:4px; color:var(--vscode-button-secondaryForeground,ButtonText); background:var(--vscode-button-secondaryBackground,ButtonFace); font:inherit; cursor:pointer; }
.startup .startup-retry[hidden] { display:none !important; }
.startup .startup-retry:focus-visible { outline:1px solid var(--vscode-focusBorder,Highlight); outline-offset:2px; }
.startup-help { max-width:230px; }
.startup-stalled .startup-progress { display:none; }
@media (prefers-reduced-motion:no-preference) {
 .startup-progress span { animation:db-startup-progress 1.3s ease-in-out infinite alternate; }
 .startup-mark { animation:db-startup-mark 1.8s ease-in-out infinite alternate; }
 .startup-stalled .startup-mark { animation:none; }
 @keyframes db-startup-progress { from { transform:translateX(0); } to { transform:translateX(150%); } }
 @keyframes db-startup-mark { from { opacity:.65; } to { opacity:1; } }
}
@media (forced-colors:active) { .startup-progress span { background:CanvasText; } }
`;
export function startupMarkup(version: string) {
  const safeVersion = /^[0-9A-Za-z.+-]{1,40}$/.test(version) ? version : '';
  const mark = assets.devbridge;
  return (
    '<section class="startup" data-key="startup" aria-labelledby="startup-title"><div class="startup-mark"><svg aria-hidden="true" width="64" height="64" viewBox="0 0 ' +
    mark.width +
    ' ' +
    mark.height +
    '">' +
    mark.body +
    '</svg></div><h1 id="startup-title">DevBridge</h1>' +
    (safeVersion ? '<p class="startup-version">v' + safeVersion + '</p>' : '') +
    '<div class="startup-progress" aria-hidden="true"><span></span></div><p id="startup-status" role="status">Loading control center…</p><button type="button" class="secondary startup-retry" id="startup-retry" hidden>Retry initialization</button><p class="muted startup-help">If loading stalls, close and reopen DevBridge or reload the VS Code window.</p><noscript><p class="muted">JavaScript is required to load the control center.</p></noscript></section>'
  );
}
