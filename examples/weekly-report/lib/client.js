window.__ModuleLoader__.load({
	id: "dsh-weekly-report-example",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// client-styles.ts
		var client_styles_default = `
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
`;
		// client.tsx
		const PANEL_ID = "weekly-report";
		const inject = ["slots", "connection"];
		function apply(ctx) {
			const connection = ctx.get("connection");
			ctx.inject(["layout"], (pageCtx) => {
				const slots = pageCtx.slots;
				if (slots === void 0) return;
				const stopMain = slots.inject("main", () => slots.register({
					name: "main",
					key: PANEL_ID,
					inject: () => ({ connection })
				}, WeeklyReportPanel));
				const stopSidebar = slots.inject("sidebar.panellist", () => slots.register({
					name: "sidebar.panellist",
					id: PANEL_ID,
					order: 45,
					label: () => "业务周报"
				}, WeeklyReportIcon));
				return () => {
					stopSidebar();
					stopMain();
				};
			});
		}
		function WeeklyReportIcon({ size }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				"aria-hidden": "true",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
					d: "M6 3.75h8l4 4v12.5H6a2 2 0 0 1-2-2v-12.5a2 2 0 0 1 2-2Z",
					stroke: "currentColor",
					strokeWidth: "1.7",
					strokeLinejoin: "round"
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
					d: "M14 4v4h4M8 12h8M8 15.5h8",
					stroke: "currentColor",
					strokeWidth: "1.7",
					strokeLinecap: "round"
				})]
			});
		}
		function WeeklyReportPanel({ connection }) {
			const titleId = (0, react.useId)();
			const [reports, setReports] = (0, react.useState)([]);
			const [selected, setSelected] = (0, react.useState)(null);
			const [markdown, setMarkdown] = (0, react.useState)("");
			const [period, setPeriod] = (0, react.useState)("本周");
			const [loading, setLoading] = (0, react.useState)(true);
			const [operation, setOperation] = (0, react.useState)(null);
			const pending = operation !== null;
			const [error, setError] = (0, react.useState)("");
			const loadReports = (0, react.useCallback)(async (signal) => {
				setLoading(true);
				setError("");
				try {
					const result = await connection.rpc.call("/api", "dsh-weekly-report-example/list", {}, signal);
					if (!result.ok || !Array.isArray(result.value.reports)) throw new Error("无法加载周报记录，请稍后重试。");
					setReports(result.value.reports);
				} catch (e) {
					if (!signal?.aborted) setError(messageOf(e, "无法连接本机 DSH 服务，请稍后重试。"));
				} finally {
					if (!signal?.aborted) setLoading(false);
				}
			}, [connection]);
			(0, react.useEffect)(() => {
				const controller = new AbortController();
				loadReports(controller.signal);
				return () => controller.abort();
			}, [loadReports]);
			const openReport = async (report) => {
				setSelected(report);
				setMarkdown("");
				setError("");
				setOperation("read");
				try {
					const result = await connection.rpc.call("/api", "dsh-weekly-report-example/read", { id: report.id });
					if (!result.ok || typeof result.value.markdown !== "string") throw new Error("无法读取这份周报。");
					setMarkdown(result.value.markdown);
					setSelected(result.value.report);
				} catch (e) {
					setError(messageOf(e, "无法读取这份周报。"));
				} finally {
					setOperation(null);
				}
			};
			const createReport = async () => {
				setOperation("create");
				setError("");
				setSelected(null);
				setMarkdown("");
				try {
					const result = await connection.rpc.call("/api", "dsh-weekly-report-example/create", { period });
					if (!result.ok || typeof result.value.markdown !== "string") throw new Error("周报生成失败，请稍后重试。");
					setSelected(result.value.report);
					setMarkdown(result.value.markdown);
					await loadReports();
				} catch (e) {
					setError(messageOf(e, "周报生成失败，请稍后重试。"));
				} finally {
					setOperation(null);
				}
			};
			const download = () => {
				if (!selected || !markdown) return;
				const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
				const link = document.createElement("a");
				link.href = url;
				link.download = selected.fileName;
				document.body.append(link);
				link.click();
				link.remove();
				window.setTimeout(() => URL.revokeObjectURL(url), 1e3);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "weekly-report",
				"aria-labelledby": titleId,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: client_styles_default }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "weekly-report__header",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", {
							id: titleId,
							children: "业务周报"
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "weekly-report__demo",
							role: "note",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								"aria-hidden": "true",
								children: "ⓘ"
							}), " 演示数据"]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "weekly-report__workspace",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
							className: "weekly-report__history",
							"aria-label": "周报历史",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "weekly-report__history-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: "历史周报" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: reports.length })]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "weekly-report__period",
									role: "group",
									"aria-label": "报告周期",
									children: ["本周", "上周"].map((value) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										"aria-pressed": period === value,
										className: period === value ? "is-active" : "",
										onClick: () => setPeriod(value),
										disabled: pending,
										children: value
									}, value))
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									className: "weekly-report__create",
									type: "button",
									onClick: () => void createReport(),
									disabled: pending,
									children: operation === "create" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "weekly-report__spinner",
										"aria-hidden": "true"
									}), "正在生成"] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										"aria-hidden": "true",
										children: "＋"
									}), "生成周报"] })
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "weekly-report__list",
									"aria-live": "polite",
									children: loading ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "weekly-report__muted",
										children: "正在加载…"
									}) : reports.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: "weekly-report__muted",
										children: "暂无历史周报"
									}) : reports.map((report) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
										type: "button",
										className: `weekly-report__item${selected?.id === report.id ? " is-selected" : ""}`,
										onClick: () => void openReport(report),
										disabled: pending,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "weekly-report__item-title",
											children: [report.period, "业务周报"]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", {
											dateTime: new Date(report.createdAt).toISOString(),
											children: formatDate(report.createdAt)
										})]
									}, report.id))
								})
							]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("main", {
							className: "weekly-report__preview",
							"aria-label": "周报预览",
							"aria-busy": pending,
							children: [error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "weekly-report__error",
								role: "alert",
								children: error
							}), pending && !markdown ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "weekly-report__empty",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "weekly-report__spinner",
									"aria-hidden": "true"
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "正在准备报告…" })]
							}) : markdown && selected ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "weekly-report__preview-toolbar",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "weekly-report__file-mark",
									"aria-hidden": "true",
									children: "MD"
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: selected.fileName })] }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									type: "button",
									onClick: download,
									children: ["下载 Markdown ", /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										"aria-hidden": "true",
										children: "↓"
									})]
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("article", {
								className: "weekly-report__document",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MarkdownDocument, { source: markdown })
							})] }) : !error && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "weekly-report__empty",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "weekly-report__empty-icon",
										"aria-hidden": "true",
										children: "▤"
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: "选择一份周报" }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: "从左侧打开历史报告，或生成一份新的业务周报。" })
								]
							})]
						})]
					})
				]
			});
		}
		function MarkdownDocument({ source }) {
			const lines = source.split(/\r?\n/);
			const nodes = [];
			let list = [];
			const flush = (key) => {
				if (list.length === 0) return;
				nodes.push(/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", { children: list.map((item, i) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: item }, i)) }, `ul-${key}`));
				list = [];
			};
			lines.forEach((line, index) => {
				if (/^\s*[-*]\s+/.test(line)) {
					list.push(line.replace(/^\s*[-*]\s+/, ""));
					return;
				}
				flush(index);
				const heading = /^(#{1,3})\s+(.+)$/.exec(line);
				const notice = /^>\s*\*\*(.+)\*\*\s*$/.exec(line);
				if (heading) {
					const level = heading[1].length;
					nodes.push(level === 1 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", { children: heading[2] }, index) : level === 2 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: heading[2] }, index) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: heading[2] }, index));
				} else if (notice) nodes.push(/* @__PURE__ */ (0, react_jsx_runtime.jsx)("blockquote", { children: notice[1] }, index));
				else if (line.trim()) nodes.push(/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: line }, index));
			});
			flush(lines.length);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: nodes });
		}
		const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
			month: "long",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit"
		});
		function formatDate(value) {
			return Number.isFinite(value) ? dateFormatter.format(new Date(value)) : "";
		}
		function messageOf(error, fallback) {
			return error instanceof Error && error.message ? error.message : fallback;
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
