// DSH 0.3.0-rc.1 has no platform mark API. Keep the native buttons and their handlers.
window.__ModuleLoader__.load({
  id: 'dsh-weixin',
  factory() {
    const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <rect width="48" height="48" rx="11" fill="#07C160"/>
      <g fill="white">
        <path d="M14 31 9 34l1.4-5C.3 21 6 9 19.5 9 27 9 33 13.4 34 19c-9-1.6-16.6 4.6-15.3 13A17 17 0 0 1 14 31Z"/>
        <path d="M38.6 36.5 40 41l-4.7-2.5C27.6 41 20 36.7 20 29.8 20 24.5 25.2 20 31.5 20S43 24.5 43 29.8c0 2.7-1.6 5.1-4.4 6.7Z"/>
      </g>
      <g fill="#07C160">
        <circle cx="14.5" cy="17" r="1.8"/><circle cx="24" cy="17" r="1.8"/>
        <circle cx="27.5" cy="27" r="1.5"/><circle cx="35.5" cy="27" r="1.5"/>
      </g>
    </svg>`
    // The IM dialog renders notice.code beside its QR. Only enhance our own challenge.
    const modal = 'dialog, [role="dialog"], [aria-modal="true"]'
    const pinStyle = `
      [data-wx-scan], [data-wx-footer] { display:none !important }
      .wx-bind { text-align:center; padding:12px 0 0; color:var(--dsw-alias-label-primary) }
      .wx-bind .wx-logo { display:block; width:42px; margin:0 auto 14px }
      .wx-bind label { display:block; font-size:17px; font-weight:600; line-height:26px }
      .wx-bind p { margin:6px 0 22px; font-size:14px; color:var(--dsw-alias-label-secondary) }
      .wx-cells { display:flex; gap:8px; position:relative; max-width:328px; margin:auto }
      .wx-cells span { flex:1; height:52px; line-height:52px; border-radius:10px; font-size:20px;
        border:1px solid var(--dsw-alias-border-l2,#ddd); box-sizing:border-box }
      .wx-cells:focus-within .current { border-color:#4d6bfe; box-shadow:0 0 0 3px #4d6bfe1a }
      .wx-cells:focus-within .current:empty::before { content:""; display:inline-block;
        height:21px; border-left:2px solid #4d6bfe; vertical-align:middle }
      .wx-cells input { position:absolute; inset:0; width:100%; height:100%; padding:0; opacity:0; cursor:text }
      .wx-bind [role="alert"] { min-height:20px; margin:10px 0 14px; font-size:13px;
        color:var(--dsw-alias-state-error-primary,#d33) }
      .wx-actions { display:flex; justify-content:flex-end; gap:8px; padding-bottom:2px }
      .wx-actions button { min-width:72px; height:36px; border-radius:var(--dsw-radius-md,10px);
        border:1px solid var(--dsw-alias-border-l2,#ddd); font:inherit; font-size:14px;
        cursor:pointer; background:transparent; color:inherit }
      .wx-actions button[type=submit] { background:#4d6bfe; border-color:transparent; color:white }
      .wx-actions button:hover:not(:disabled) { filter:brightness(.94) }
      .wx-actions button:disabled { cursor:default; opacity:.45 }`

    function mountPin(scan, footer, id, retry, rpc) {
      const lifetime = new AbortController()
      const form = document.createElement('form')
      form.className = 'wx-bind'
      form.innerHTML = `<div class="wx-logo" aria-hidden="true">${mark}</div>
        <label for="wx-bind-input">微信绑定</label>
        <p id="wx-bind-help">请输入手机微信显示的 6 位数字</p>
        <div class="wx-cells">
          ${'<span aria-hidden="true"></span>'.repeat(6)}
          <input id="wx-bind-input" type="password" autocomplete="one-time-code" inputmode="numeric"
            aria-describedby="wx-bind-help wx-bind-error" maxlength="6" required pattern="[0-9]{6}">
        </div>
        <div role="alert" id="wx-bind-error"></div>
        <div class="wx-actions"><button type="button">取消</button><button type="submit" disabled>确认</button></div>`
      const input = form.querySelector('input')
      const cells = form.querySelectorAll('span')
      const submit = form.querySelector('[type=submit]')
      const error = form.querySelector('[role=alert]')
      const close = scan.closest(modal).querySelector('h2 + button')
      form.querySelector('[type=button]').onclick = () => (close ?? footer.querySelector('button')).click()
      const sync = () => {
        input.value = input.value.replace(/[^0-9]/g, '').slice(0, 6)
        const count = input.value.length
        cells.forEach((cell, i) => {
          cell.textContent = i < count ? '•' : ''
          cell.classList.toggle('current', i === count)
        })
        submit.disabled = count !== 6 || input.disabled
      }
      input.oninput = () => { error.textContent = ''; sync() }
      input.onclick = () => input.setSelectionRange(input.value.length, input.value.length)
      input.onpaste = event => {
        event.preventDefault()
        const digits = event.clipboardData.getData('text').replace(/\s/g, '')
        if (!/^[0-9]{6}$/.test(digits)) {
          error.textContent = '请粘贴完整的 6 位数字'
          return
        }
        input.value = digits
        input.oninput()
      }
      form.onsubmit = async event => {
        event.preventDefault()
        if (submit.disabled || !/^[0-9]{6}$/.test(input.value)) return
        input.disabled = submit.disabled = true
        submit.textContent = '验证中…'
        error.textContent = ''
        try {
          const result = await rpc.call('/api', 'dsh-weixin/verify', { id, code: input.value },
            AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]))
          if (!result.ok || !result.value?.ok) throw new Error()
          input.value = ''
        } catch {
          if (lifetime.signal.aborted) return
          input.disabled = false
          input.value = ''
          sync()
          submit.textContent = '确认'
          error.textContent = '提交失败，请重试或重新扫码'
          input.focus()
        }
      }
      scan.setAttribute('data-wx-scan', '')
      footer.setAttribute('data-wx-footer', '')
      scan.after(form)
      if (retry) error.textContent = '验证未通过，请重新输入手机显示的数字'
      sync()
      input.focus()
      return () => {
        lifetime.abort()
        input.value = ''
        form.remove()
        scan.removeAttribute('data-wx-scan')
        footer.removeAttribute('data-wx-footer')
      }
    }

    function watchPin(ctx) {
      let current
      function refresh() {
        if (current?.notice.isConnected && current.notice.textContent === current.text) return
        current?.dispose()
        current = undefined
        for (const notice of document.querySelectorAll(':is(' + modal + ') p')) {
          const text = notice.textContent
          const match = /wx-pin-([a-f0-9]{32})(-retry)?$/.exec(text)
          if (!match) continue
          const scan = notice.parentElement
          const footer = scan.parentElement.nextElementSibling
          if (!scan.querySelector('[role=status]') || !footer?.querySelector('button')) continue
          current = { notice, text, dispose: mountPin(scan, footer, match[1], !!match[2], ctx.get('connection').rpc) }
          break
        }
      }
      const observer = new MutationObserver(records => {
        if (current || records.some(r => r.target instanceof Element && r.target.closest(modal) ||
          [...r.addedNodes].some(node => node instanceof Element && (node.matches(modal) || node.querySelector(modal))))) refresh()
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      refresh()
      return () => { observer.disconnect(); current?.dispose() }
    }
    function apply(ctx) {
      ctx.effect(() => watchPin(ctx), 'weixin verification')
      const selector = '[role="radiogroup"] > button[role="radio"]'
      const attr = 'data-dsh-weixin-mark'
      const labelAttr = 'data-dsh-weixin-label'
      const style = document.createElement('style')
      style.textContent = pinStyle + `[${attr}] { background: center / 24px 24px no-repeat url("data:image/svg+xml,${encodeURIComponent(mark)}"); }
        [${attr}] > svg { visibility: hidden; }`
      function update(root) {
        for (const button of root.querySelectorAll(selector)) {
          const icon = button.querySelector(':scope > span[aria-hidden="true"]:first-child')
          if (!icon?.querySelector('svg')) continue
          const labelNode = icon.nextElementSibling?.firstElementChild
          const label = labelNode?.textContent?.trim()
          const inDialog = !!button.closest('dialog, [role="dialog"], [aria-modal="true"]')
          const isWeixin = inDialog && (label === 'weixin' || label === '微信')
          icon.toggleAttribute(attr, isWeixin)
          if (isWeixin && label === 'weixin' && labelNode.childNodes.length === 1 && labelNode.firstChild.nodeType === Node.TEXT_NODE) {
            labelNode.setAttribute(labelAttr, labelNode.textContent)
            labelNode.firstChild.data = '微信'
          }
        }
      }
      document.head.append(style)
      update(document)
      const observer = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof Element) update(node.closest('[role="radiogroup"]') ?? node)
          }
        }
      })
      observer.observe(document.body, { childList: true, subtree: true })
      ctx.effect(() => () => {
        observer.disconnect()
        style.remove()
        document.querySelectorAll(`[${attr}]`).forEach(icon => icon.removeAttribute(attr))
        document.querySelectorAll(`[${labelAttr}]`).forEach(label => {
          if (label.firstChild?.data === '微信') label.firstChild.data = label.getAttribute(labelAttr)
          label.removeAttribute(labelAttr)
        })
      }, 'weixin platform mark')
    }
    return { name: 'dsh-weixin/client', inject: ['connection'], apply }
  },
})
