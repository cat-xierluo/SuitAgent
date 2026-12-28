// Injected only by the fixture-qa desktop build. Use the actual workspace, UI and IPC.
void (async () => {
  const bridge = window.__TAURI_INTERNALS__
  const report = { ok: false, checks: [], errors: [] }
  const keys = ['suitagent.language.v1', 'sa.mode']
  const saved = keys.map((key) => localStorage.getItem(key))
  function check(value, name) {
    if (!value) throw Error(name)
    report.checks.push(name)
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 80))
  async function find(selector, text = '') {
    const end = Date.now() + 15000
    do {
      const found = Array.from(document.querySelectorAll(selector)).find(
        (el) => el.getClientRects().length && el.innerText.includes(text),
      )
      if (found) return found
      await pause()
    } while (Date.now() < end)
    throw Error('未找到 ' + selector + ' ' + text + ' ' + document.body.innerText.slice(-260))
  }
  async function click(selector, text = '') {
    const item = await find(selector, text)
    if (item.disabled) throw Error('控件不可用 ' + selector)
    item.click()
    await pause()
  }
  async function setValue(el, value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await pause()
  }
  const api = (op, params = {}) => bridge.invoke('dispatch', { demo: false, op, params })
  const original = '[data-testid="reconnect-original"]'
  const confirm = '[data-testid="reconnect-confirm"]'
  const confirmName = '[data-testid="reconnect-confirm-name"]'
  try {
    await click('.sa-bell')
    await setValue(await find('[data-testid="language"]'), 'zh-CN')
    await click('.st-switch', '切换到个人工作区')
    await find('.sa-profile', '个人工作区')
    const [before] = await api('matter.list')
    check(!before.writable && before.name === '重连演练', '已隔离的试验案初始为只读')
    const preview = await api('matter.rebind.preview', {
      id: before.id,
      revision: before.revision,
      path: before.path,
    })
    report.identityStatus = preview.identityStatus
    check(['legacy', 'unknown'].includes(preview.identityStatus), '预览要求本人核实')
    await click('.sa-nav button', '案件总表')
    await find('.pf-root', before.name)
    await click('.pf-root button', '打开全案')
    await find('.sa-case h1', before.name)
    check(
      !!(await find(original, '核对原位置并恢复')) &&
        !document.querySelector('[data-testid="reconnect-relocate"]'),
      '原路径身份变化显示专用入口',
    )
    await click(original)
    await find(confirm)
    await click('dialog footer button', '取消')
    check(!(await api('matter.get', { id: before.id })).writable, '取消后仍只读')
    await click(original)
    const save = await find(confirm)
    check(save.disabled, '未核对不能提交')
    const modal = save.closest('dialog')
    check(
      modal.innerText.includes(before.path) && modal.innerText.includes(before.name),
      '展示实际目录与案名',
    )
    if (preview.identityStatus === 'legacy') {
      await find('dialog', '缺少历史持久身份')
      await setValue(await find(confirmName), '另一个案卷')
      await click('dialog input[type=checkbox]')
      check(save.disabled, '案名不匹配时仍不能提交')
      await setValue(await find(confirmName), before.name)
    } else {
      await find('dialog', '设备号已变化')
      check(!document.querySelector(confirmName), '已留存证据时无旧卷案名输入框')
      await click('dialog input[type=checkbox]')
    }
    check(
      !save.disabled && save.getBoundingClientRect().bottom <= innerHeight + 1,
      '核对后可看见并使用确认按钮',
    )
    await click(confirm)
    for (let i = 0; i < 100 && (document.querySelector(confirm) || document.querySelector(original)); i++)
      await pause()
    const after = await api('matter.get', { id: before.id })
    check(
      !document.querySelector(confirm) && !document.querySelector(original) && after.writable,
      '本人确认后已恢复并刷新桌面',
    )
    check(after.path === before.path && after.revision === before.revision, '原路径与案卷版本不变')
    report.ok = true
  } catch (e) {
    report.errors.push(String(e))
  }
  keys.forEach((key, index) => {
    if (saved[index] === null) localStorage.removeItem(key)
    else localStorage.setItem(key, saved[index])
  })
  await bridge.invoke('qa_completed', { report })
})()
