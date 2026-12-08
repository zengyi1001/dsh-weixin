export default `
.weekly-report {
  --wr-line: color-mix(in srgb, currentColor 12%, transparent);
  --wr-muted: color-mix(in srgb, currentColor 60%, transparent);
  --wr-surface: var(--dsh-surface, var(--color-background, Canvas));
  --wr-raised: var(--dsh-surface-raised, var(--color-background-secondary, color-mix(in srgb, currentColor 4%, Canvas)));
  --wr-accent: var(--dsh-accent, var(--color-accent, #5267d9));
  color: inherit;
  min-height: 100%;
  padding: clamp(20px, 3vw, 36px);
  box-sizing: border-box;
  font: inherit;
}
.weekly-report *, .weekly-report *::before, .weekly-report *::after { box-sizing: border-box; }
.weekly-report__header { display:flex; align-items:flex-start; justify-content:space-between; gap:20px; max-width:1400px; margin:0 auto 26px; }
.weekly-report__header h1 { font-size:clamp(24px, 3vw, 32px); line-height:1.2; letter-spacing:-.025em; margin:0; }
.weekly-report__demo { flex:none; border:1px solid color-mix(in srgb, #ad7622 28%, transparent); background:color-mix(in srgb, #d5a34a 10%, var(--wr-surface)); color:color-mix(in srgb, currentColor 78%, #9b6512); border-radius:999px; padding:8px 12px; font-size:12px; }
.weekly-report__workspace { display:grid; grid-template-columns:minmax(220px, 270px) minmax(0, 1fr); gap:18px; max-width:1400px; min-height:min(680px, calc(100vh - 190px)); margin:0 auto; }
.weekly-report__history, .weekly-report__preview { border:1px solid var(--wr-line); background:var(--wr-surface); border-radius:14px; min-width:0; }
.weekly-report__history { padding:16px 12px; display:flex; flex-direction:column; }
.weekly-report__history-head { display:flex; align-items:center; gap:8px; padding:0 4px 14px; }
.weekly-report__history-head h2 { font-size:14px; margin:0; font-weight:650; }
.weekly-report__history-head span { font-size:11px; color:var(--wr-muted); border:1px solid var(--wr-line); border-radius:20px; padding:1px 7px; }
.weekly-report__period { display:grid; grid-template-columns:1fr 1fr; gap:4px; padding:3px; border-radius:9px; background:var(--wr-raised); }
.weekly-report__period button { border:0; border-radius:7px; background:transparent; color:var(--wr-muted); padding:7px; font:inherit; font-size:12px; cursor:pointer; }
.weekly-report__period button.is-active { background:var(--wr-surface); color:inherit; box-shadow:0 1px 3px #0002; }
.weekly-report__create { margin:12px 0 16px; display:flex; justify-content:center; align-items:center; gap:7px; min-height:38px; padding:8px 12px; border:0; border-radius:9px; background:var(--wr-accent); color:white; font:inherit; font-size:13px; font-weight:600; cursor:pointer; }
.weekly-report button:focus-visible { outline:2px solid var(--wr-accent); outline-offset:2px; }
.weekly-report button:disabled { opacity:.65; cursor:wait; }
.weekly-report__list { display:flex; flex-direction:column; gap:4px; overflow:auto; }
.weekly-report__item { display:flex; flex-direction:column; align-items:flex-start; gap:5px; width:100%; padding:10px; border:1px solid transparent; border-radius:9px; color:inherit; background:transparent; font:inherit; text-align:left; cursor:pointer; }
.weekly-report__item:hover, .weekly-report__item.is-selected { background:var(--wr-raised); }
.weekly-report__item.is-selected { border-color:var(--wr-line); }
.weekly-report__item-title { font-size:13px; font-weight:550; }
.weekly-report__item time, .weekly-report__muted { color:var(--wr-muted); font-size:12px; }
.weekly-report__muted { padding:8px 6px; line-height:1.6; }
.weekly-report__preview { overflow:auto; position:relative; }
.weekly-report__preview-toolbar { position:sticky; top:0; z-index:1; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 18px; border-bottom:1px solid var(--wr-line); background:var(--wr-surface); color:var(--wr-muted); font-size:12px; }
.weekly-report__preview-toolbar > div { display:flex; align-items:center; gap:9px; min-width:0; }
.weekly-report__preview-toolbar > div > span:last-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.weekly-report__file-mark { display:inline-grid; place-items:center; width:25px; height:25px; border:1px solid var(--wr-line); border-radius:6px; font-size:9px; font-weight:700; color:var(--wr-accent); }
.weekly-report__preview-toolbar button { border:1px solid var(--wr-line); border-radius:7px; background:transparent; color:inherit; padding:7px 10px; font:inherit; cursor:pointer; white-space:nowrap; }
.weekly-report__preview-toolbar button:hover { background:var(--wr-raised); }
.weekly-report__document { max-width:760px; margin:0 auto; padding:clamp(24px, 5vw, 56px); line-height:1.75; overflow-wrap:anywhere; }
.weekly-report__document h1 { font-size:28px; line-height:1.3; letter-spacing:-.025em; margin:0 0 22px; }
.weekly-report__document h2 { font-size:19px; margin:30px 0 10px; padding-bottom:8px; border-bottom:1px solid var(--wr-line); }
.weekly-report__document h3 { font-size:16px; margin:22px 0 8px; }
.weekly-report__document blockquote { margin:0 0 20px; padding:10px 14px; border-inline-start:2px solid var(--wr-line); color:var(--wr-muted); }
.weekly-report__document p, .weekly-report__document li { font-size:14px; }
.weekly-report__document ul { padding-left:22px; }
.weekly-report__document li + li { margin-top:5px; }
.weekly-report__empty { min-height:360px; height:100%; display:flex; flex-direction:column; justify-content:center; align-items:center; text-align:center; padding:28px; color:var(--wr-muted); }
.weekly-report__empty h2 { color:inherit; font-size:16px; margin:14px 0 4px; }
.weekly-report__empty p { max-width:340px; font-size:13px; line-height:1.6; margin:4px 0; }
.weekly-report__empty-icon { width:42px; height:42px; display:grid; place-items:center; border:1px solid var(--wr-line); border-radius:12px; color:var(--wr-accent); font-size:22px; }
.weekly-report__spinner { width:14px; height:14px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:wr-spin .7s linear infinite; }
.weekly-report__error { margin:14px; padding:11px 13px; border:1px solid color-mix(in srgb, #bf4545 35%, transparent); border-radius:8px; color:#a63838; background:color-mix(in srgb, #bf4545 7%, var(--wr-surface)); font-size:13px; }
@keyframes wr-spin { to { transform:rotate(360deg); } }
@media (max-width:700px) {
  .weekly-report { padding:18px 14px; }
  .weekly-report__header { flex-direction:column; margin-bottom:18px; }
  .weekly-report__workspace { grid-template-columns:1fr; min-height:0; }
  .weekly-report__history { min-height:190px; max-height:280px; }
  .weekly-report__preview { min-height:430px; }
  .weekly-report__document { padding:28px 22px; }
}
@media (prefers-reduced-motion:reduce) { .weekly-report__spinner { animation-duration:1.8s; } }
`
