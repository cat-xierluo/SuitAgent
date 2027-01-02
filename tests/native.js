void (async () => {
  const report = { ok: false, checks: [], errors: [] }
  addEventListener('error', (e) => report.errors.push(String(e.message || e.error)))
  addEventListener('unhandledrejection', (e) => report.errors.push(String(e.reason)))
  const pause = (ms) => new Promise((r) => setTimeout(r, ms))
  const visible = (el) => el?.getClientRects().length > 0
  const all = (s) => Array.from(document.querySelectorAll(s)).filter(visible)
  const wait = async (func, msg) => {
    const end = Date.now() + 26000
    // Poll asynchronous predicates as well. Inspect the DOM once on wake, even
    // if WebKit delayed the last timer while the test window was occluded.
    for (;;) {
      const res = await func()
      if (res) return res
      if (Date.now() >= end) break
      await pause(70)
    }
    throw Error(
      msg +
        ' 超时。' +
        [document.visibilityState, document.hasFocus(), document.activeElement?.className].join('/') +
        ' · ' +
        document.body.innerText.replace(/sa-channel-[a-f0-9]+/gi, '[credential]').slice(-650),
    )
  }
  const find = (selector, txt = '') =>
    wait(() => all(selector).find((e) => e.innerText.includes(txt)), selector + ' ' + txt)
  async function click(s, t = '') {
    const control = await wait(
      () => all(s).find((e) => e.innerText.includes(t) && !e.disabled),
      s + ' 可用 ' + (t || ''),
    )
    control.click()
    await pause(120)
  }
  async function input(s, v) {
    const e = await find(s)
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value').set.call(e, v)
    e.dispatchEvent(new Event('input', { bubbles: true }))
    e.dispatchEvent(new Event('change', { bubbles: true }))
    await pause(100)
  }
  const checked = (condition, txt) => {
    if (!condition) throw Error(txt)
    report.checks.push(txt)
  }
  const bridge = window.__TAURI_INTERNALS__
  const api = (op, params = {}) => bridge.invoke('dispatch', { demo: true, op, params })
  const languageKey = 'suitagent.language.v1'
  const oldLanguage = localStorage.getItem(languageKey)
  const displayKey = 'suitagent.appearance.v1'
  const oldDisplay = localStorage.getItem(displayKey)
  const deskKey = 'suitagent.desk.v1.demo'
  const oldDesk = localStorage.getItem(deskKey)
  function restoreDesk() {
    if (oldLanguage === null) localStorage.removeItem(languageKey)
    else localStorage.setItem(languageKey, oldLanguage)
    if (oldDesk === null) localStorage.removeItem(deskKey)
    else localStorage.setItem(deskKey, oldDesk)
  }
  try {
    await input('.ah-compose textarea', '青禾案进度怎么样了？')
    const draftInput = await find('.ah-compose textarea')
    const initialLook = document.documentElement.dataset.skin
    const storagePrototype = Object.getPrototypeOf(localStorage)
    const originalSetItem = storagePrototype.setItem
    const originalRemoveItem = storagePrototype.removeItem
    let displayWrites = 0
    try {
      storagePrototype.setItem = function (key, value) {
        if (key === displayKey) displayWrites++
        return originalSetItem.call(this, key, value)
      }
      storagePrototype.removeItem = function (key) {
        if (key === displayKey) displayWrites++
        return originalRemoveItem.call(this, key)
      }
      await click('.dm-trigger')
      await click('.sa-modal .sa-actions button', '完成')
      checked(displayWrites === 0 && localStorage.getItem(displayKey) === oldDisplay, '未修改外观不写入')
      await click('.dm-trigger')
      checked(
        all('.dm-picks button').length === 6 &&
          !all('.dm-picks').some((el) => el.innerText.includes('经典纸面')),
        '六款外观，已移除经典纸面',
      )
      for (const [label, id, face] of [
        ['青瓷光栅', 'jade', 'blocks'],
        ['朱砂印点', 'seal', 'cut'],
        ['琥珀终端', 'amber', 'type'],
        ['紫夜星图', 'nebula', 'dots'],
      ]) {
        await click('.dm-picks button', label)
        checked(
          document.documentElement.dataset.skin === id && all('.sa-nav .sa-glyph')[0]?.dataset.face === face,
          label + '同步切换导航图形',
        )
      }
      await click('.dm-picks button', '墨蓝字符')
      await find('.dm-sky canvas')
      checked(document.documentElement.dataset.skin === 'ascii', '同页改为字符外观')
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        await click('.dm-modes button', '静止')
        checked(document.documentElement.dataset.motion === 'still', '可禁用动效')
        await click('.dm-modes button', '短动效')
        await click('.dm-pointer-modes button', '增强')
        checked(document.documentElement.dataset.pointer === 'vivid', '增强鼠标反馈')
        await click('.dm-pointer-modes button', '移动轻拨')
      }
      await click('.dm-picks button', '蓝色点阵')
      await click('.sa-modal .sa-actions button', '取消')
      checked(displayWrites === 0 && localStorage.getItem(displayKey) === oldDisplay, '取消外观预览不写入')
      await click('.dm-trigger')
      const changedLook = initialLook === 'matrix' ? 'jade' : 'matrix'
      await click('.dm-picks button[data-tone="' + changedLook + '"]')
      await click('.sa-modal .sa-actions button', '完成')
      const globe = await find('.dm-sky canvas')
      await wait(() => {
        const ctx = globe.getContext('2d')
        return ctx.getImageData(0, 0, globe.width, globe.height).data.some((x) => x !== 0)
      }, '首页点阵渲染')
      checked(
        draftInput === (await find('.ah-compose textarea')) && draftInput.value === '青禾案进度怎么样了？',
        '切换外观保留原输入框和未发送内容',
      )
      const savedDisplay = JSON.parse(localStorage.getItem(displayKey))
      checked(savedDisplay.look === changedLook && displayWrites === 1, '明确修改后只保存一次显示偏好')
      let oldPointer
      try {
        oldPointer = JSON.parse(oldDisplay)?.pointer
      } catch {}
      if (oldPointer === 'click') checked(savedDisplay.pointer === 'click', '旧点击偏好保持原值')
      await click('.dm-trigger')
      await click('.dm-picks button[data-tone="' + initialLook + '"]')
      await click('.sa-modal .sa-actions button', '完成')
      checked(document.documentElement.dataset.skin === initialLook, '恢复原外观')
    } finally {
      storagePrototype.setItem = originalSetItem
      storagePrototype.removeItem = originalRemoveItem
      if (oldDisplay === null) localStorage.removeItem(displayKey)
      else localStorage.setItem(displayKey, oldDisplay)
    }
    await click('.dt-arrange')
    await click('.dt-presets button', '简洁')
    await click('[data-add="agenda"]')
    await click('button[aria-label="前移近七日安排"]')
    await click('button[aria-label="近七日安排改为全宽"]')
    await click('.sa-actions button', '保存布局')
    const savedLayout = JSON.parse(localStorage.getItem(deskKey))
    checked(
      savedLayout[2].id === 'agenda' && savedLayout[2].wide && !JSON.stringify(savedLayout).includes('青禾'),
      '自定义首页只保存模块位置和尺寸',
    )
    await find('.dt-card[data-module="agenda"]', '近七日安排')
    await click('.dt-arrange')
    await click('.dt-presets button', '案管优先')
    await click('.sa-actions button', '取消')
    checked(JSON.parse(localStorage.getItem(deskKey))[2].id === 'agenda', '取消编辑保留已保存布局')
    await click('.dt-arrange')
    await click('.dt-presets button', '简洁')
    await click('.sa-actions button', '保存布局')
    checked(
      draftInput === (await find('.ah-compose textarea')) && draftInput.value === '青禾案进度怎么样了？',
      '编排首页保留原输入框与未发送内容',
    )
    if (
      typeof HTMLElement.prototype.showPopover === 'function' &&
      !matchMedia('(forced-colors: active), (pointer: coarse)').matches
    ) {
      const sel = await find('select[aria-label="办理方式"]')
      sel.focus()
      sel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      const menu = await find('.dm-menu', '仅安排任务')
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      await pause(100)
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await wait(() => sel.value === 'queue', '选择任务队列')
      sel.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      await click('.dm-menu [role=option]', '直接开工')
      checked(sel.value === 'run', '主题菜单键盘、点选与业务值同步')
    }
    await click('.sb-logo')
    await click('.sb-actions button', '暂停')
    await find('.sb-paused')
    await click('.sb-paused')
    const closeGame = await find('dialog[aria-label="小猫摘星"] header button')
    closeGame.focus()
    closeGame.dispatchEvent(new KeyboardEvent('keydown', { key: '4', bubbles: true }))
    await find('.sb-stats', '2 / 7')
    checked(document.activeElement === closeGame, '弹窗标题栏有焦点时数字键可用')
    closeGame.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
    await find('.sb-stats', '1 / 7')
    await click('.sb-node.available', '4')
    await click('.sb-actions button', '退一步')
    for (const star of '426357') await click('.sb-node.available', star)
    await find('.sb-help', '七颗星都亮了')
    await click('.sb-actions button', '下一张')
    await find('.sa-modal header', '风筝')
    await click('.sb-actions button', '回工作台')
    checked(draftInput.value === '青禾案进度怎么样了？', '摘星暂停、撤步、通关后保留交办草稿')

    checked(!all('.sa-nav').some((n) => /模型与|接入设置/.test(n.innerText)), '业务导航不再单列接入设置')
    await click('.sa-settings-link')
    await find('.st-space')
    checked(
      all('.st-tabs button .sa-glyph[data-face=dots]').length === 9 &&
        !!all('.sa-settings-link .sa-glyph[data-id=Settings]')[0] &&
        !!all('.sn-trigger .sa-glyph[data-id=Ellipsis]')[0],
      '九个设置分类、侧栏设置入口和更多均使用主题图形',
    )
    const categories = all('.st-tabs [role="tab"]')
    const navBounds = (await find('.st-tabs[aria-orientation="vertical"]')).getBoundingClientRect()
    const panelBounds = (await find('.st-panel')).getBoundingClientRect()
    checked(
      navBounds.right <= panelBounds.left + 1 &&
        categories.length === 9 &&
        categories.every(
          (button, i) =>
            (!i ||
              button.getBoundingClientRect().top >= categories[i - 1].getBoundingClientRect().bottom - 1) &&
            document.getElementById(button.getAttribute('aria-controls')),
        ) &&
        categories.filter((b) => b.tabIndex === 0).length === 1,
      '设置分类在内容左侧纵向排列，九项都有独立面板与统一键盘入口',
    )
    async function moveSetting(key, id) {
      const activeTab = await find('.st-tabs button[aria-selected="true"]')
      activeTab.focus()
      activeTab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await wait(
        () => {
          const current = document.getElementById('st-tab-' + id)
          return (
            document.activeElement === current &&
            current.tabIndex === 0 &&
            current.getAttribute('aria-selected') === 'true' &&
            visible(document.getElementById('st-panel-' + id))
          )
        },
        '设置侧栏 ' + key + ' 到 ' + id,
      )
    }
    await moveSetting('ArrowDown', 'sidebar')
    await moveSetting('End', 'about')
    await moveSetting('Home', 'workspace')
    await moveSetting('ArrowUp', 'about')
    checked(
      document.querySelector('.st-about-result[data-state="idle"]')?.textContent === '' &&
        !!(await find('.st-about', '杨卫薪律师')),
      '设置侧栏键盘跳转首尾和循环，关于页不自动检查',
    )
    checked(
      (await find('.st-licenses strong')).innerText === '个人使用许可证' &&
        !!(await find('.st-licenses > p', '律师个人可免费用于收费办案')) &&
        !!(await find('.st-licenses > p', '多租户须事先取得机构书面许可')) &&
        !!(await find('.st-licenses > p', '商业 SaaS 须事先取得商业书面许可')),
      '关于页区分个人办案、机构使用和商业授权',
    )
    for (const [label, notice] of [
      ['中文全文', '6.3 中文和英文为同一许可证的完整文本'],
      ['Full text in English', '6.3 The Chinese and English texts are complete versions'],
      ['Lucide / Feather', 'Cole Bemis'],
      ['Noto Sans SC', 'SIL OPEN FONT LICENSE'],
    ]) {
      await click('.st-licenses summary', label)
      const text = await find('.st-licenses details[open] pre', notice)
      checked(text.clientWidth > 0 && text.scrollWidth <= text.clientWidth + 1, '本机可读许可 ' + label)
      await click('.st-licenses summary', label)
    }
    await click('.st-author-link', 'github.com/cat-xierluo')
    const restartedSettings = (await api('settings.sidebar.get')).hidden.includes('calendar')
    const languageControl = '[data-testid="language"]'
    const setUi = async (lang) => {
      await input(languageControl, lang)
      await wait(() => document.documentElement.lang === lang, '界面切换 ' + lang)
    }
    const skillId = 'demo-intake-check'
    const skillRow = '[data-extension-id="demo-intake-check"]'
    const skillState = async () => (await api('extensions.list')).items.find((e) => e.id === skillId)
    async function extAction(action, version) {
      await click('[data-ext-action="' + action + '"]')
      const plan = await find('.ext-plan', version)
      checked(/SHA-256: [0-9a-f]{64}/.test(plan.innerText), '技能预览核对 ' + action + ' ' + version)
      if (action === 'update')
        checked(
          plan.innerText.includes('0.1.0 → 0.1.1') && plan.innerText.includes('草稿'),
          '升级预览展示新旧版本和变化',
        )
      checked(
        plan.getBoundingClientRect().width > 200 && plan.scrollWidth <= plan.clientWidth + 1,
        '预览和摘要未横向溢出',
      )
      if (action === 'update' || action === 'rollback') {
        for (const [lang, first, next] of [
          ['en-US', 'Initial exercise', 'List drafts separately'],
          ['ja-JP', '練習の初版', '下書きを別に記載'],
        ]) {
          await setUi(lang)
          const notes = (await find('.ext-plan', first)).innerText
          checked(
            notes.includes(next) &&
              !notes.includes('补充草稿区分') &&
              !notes.includes('初版练习') &&
              notes.indexOf(first) < notes.indexOf(next) === (action === 'update'),
            lang + ' 新旧版本说明与实际变更方向一致',
          )
        }
        await setUi('zh-CN')
      }
      await click('[data-ext-action="confirm"]')
      await wait(() => !all('.ext-plan').length && !!all('.ext[aria-busy=false]')[0], '等待技能状态落盘')
      checked(!all('.ext-error').length, '技能操作完成 ' + action)
    }
    await click('#st-tab-extensions')
    await find(skillRow)
    checked(all('.ext-row').length === 3 && !!(await find('.ext-demo', '暂无正式条目')), '仅展示三个内置示例')
    const extSource = (await find('.ext-source', 'SuitAgent Demo')).innerText
    checked(/[a-f0-9]{64}/.test(extSource), '演示目录展示完整来源摘要')
    const extPanel = await find('[data-testid="extensions"]')
    checked(extPanel.scrollWidth <= extPanel.clientWidth + 1, '扩展中心没有横向溢出')
    await click('[data-extension-id="demo-inbox"]')
    checked(
      (await find('.ext-detail', 'demo_inbox_preview')) && !all('[data-ext-action]').length,
      '连接器只展示工具',
    )
    await click('[data-extension-id="demo-intake-kit"]')
    checked((await find('.ext-detail', skillId)) && !all('[data-ext-action]').length, '套件只展示固定成员')
    await input('.ext-filters select', 'skill')
    checked(all('.ext-row').length === 1 && !!all(skillRow)[0], '按类型筛选并清除套件详情')
    await input('.ext-filters select', 'all')
    await input('.ext-filters input', '不存在的名称')
    checked(!all('.ext-row').length && !!all('.ext-list .ext-empty').length, '社区搜索空态')
    await input('.ext-filters input', '材料清点')
    checked(all('.ext-row').length === 1, '本地检索技能')
    await click(skillRow)
    if (!restartedSettings) {
      await click('[data-ext-action="install"]')
      await find('.ext-plan', '0.1.0')
      await click('.ext-plan button', '取消')
      checked(!(await skillState()).installed, '取消预览不安装')
      await extAction('install', '0.1.0')
      checked(
        !(await skillState()).enabled && (await find('[data-ext-action="use"]')).disabled,
        '安装默认停用',
      )
      await extAction('enable', '0.1.0')
      await click('[data-ext-action="use"]')
      checked(!(await find('.ext-document', '按清单逐项比对')).innerText.includes('草稿另列'), '旧版正文')
      const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
      const copies = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => copies.push(text) },
      })
      try {
        await click('.ext-document button', '复制正文')
        await find('.ext [role=status]', '正文已复制')
        checked(
          copies.length === 1 && copies[0] === (await api('extensions.use', { id: skillId })).content,
          '核对成功后只复制原文',
        )
        const external = await api('extensions.plan', { id: skillId, action: 'disable' })
        await api('extensions.apply', { token: external.token })
        await click('.ext-document button', '复制正文')
        await find('.ext-error', '技能已停用')
        checked(copies.length === 1 && !all('.ext-document').length, '另一个入口停用后清除预览且拒绝复制')
        const resume = await api('extensions.plan', { id: skillId, action: 'enable' })
        await api('extensions.apply', { token: resume.token })
      } finally {
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
        else delete navigator.clipboard
      }
      await click('.ext-header button', '刷新本机目录')
      await click('.ext-tabs button', '可更新')
      await click(skillRow)
      checked(
        (await skillState()).installed === '0.1.0' && (await skillState()).canUpdate,
        '刷新发现新版且保留旧版',
      )
      const invalidBundle = new DataTransfer()
      invalidBundle.items.add(new File(['{}'], 'invalid.json', { type: 'application/json' }))
      const fileInput = document.querySelector('.ext-import input')
      fileInput.files = invalidBundle.files
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      await find('.ext-error', '操作未完成')
      checked(
        (await api('extensions.use', { id: skillId })).version === '0.1.0' && (await skillState()).canUpdate,
        '拒绝损坏目录且旧版仍可用',
      )
      await extAction('update', '0.1.1')
      checked(
        !(await skillState()).enabled && !!all('.ext-list .ext-empty').length,
        '升级后需重新启用，清空可更新列表',
      )
      await click('.ext-tabs button', '已安装')
      await click(skillRow)
      await extAction('enable', '0.1.1')
      const installed = await skillState()
      checked(installed.enabled && installed.installed === '0.1.1', '升级后明确启用新版本')
      await click('.st-back')
      await click('[data-skill-toggle]')
      await click('[data-skill-item="demo-intake-check"]')
      await find('[data-skill-preview]', '草稿另列')
      await click('[data-skill-insert]')
      const composed = (await find('.ah-compose textarea')).value
      const selectedSkill = await api('extensions.use', { id: skillId })
      checked(
        composed.includes('SHA-256: ' + selectedSkill.sha256) && /^[a-f0-9]{64}$/.test(selectedSkill.sha256),
        '带入正文对应已选版本的完整摘要',
      )
      checked(
        composed.startsWith('青禾案进度怎么样了？') &&
          composed.includes('0.1.1') &&
          composed.includes('草稿另列'),
        '新版技能经确认带入原草稿且未发送',
      )
      await input('.ah-compose textarea', '青禾案进度怎么样了？')
    } else {
      const saved = await skillState()
      checked(
        saved.installed === '0.1.1' && saved.enabled && saved.previous === '0.1.0',
        '重启恢复安装、启用和上一版',
      )
      await extAction('rollback', '0.1.0')
      await extAction('enable', '0.1.0')
      await click('[data-ext-action="use"]')
      checked(
        !(await find('.ext-document', '按清单逐项比对')).innerText.includes('草稿另列'),
        '回退恢复旧正文',
      )
      const rolled = await api('extensions.use', { id: skillId })
      checked(
        rolled.sha256 !== (await api('extensions.list')).commit && rolled.version === '0.1.0',
        '回退后的正文摘要与目录摘要分开',
      )
      await extAction('disable', '0.1.0')
      await extAction('uninstall', '0.1.0')
      await click('.ext-tabs button', '已安装')
      checked(!(await skillState()).installed && !!all('.ext-list .ext-empty').length, '卸载后已安装为空')
      await click('.st-back')
      await click('[data-skill-toggle]')
      checked(
        !!(await find('[data-skill-empty]')) && !all('[data-skill-item]').length,
        '卸载后首页无可用技能',
      )
      await click('[data-skill-toggle]')
    }
    await click('.sa-settings-link')
    await click('#st-tab-about')
    await click('.st-about-check', '检查更新')
    const state = restartedSettings ? 'invalid' : 'available'
    const updateResult = await find('.st-about-result[data-state="' + state + '"]')
    checked(
      restartedSettings
        ? updateResult.innerText.includes('无法核对')
        : updateResult.innerText.includes('77.42.1'),
      '桌面只读本机清单，区分新版和异常格式',
    )
    const pins = all('.sa-nav .sn-pin')
    checked(
      pins.length > 0 &&
        pins.every(
          (pin) => getComputedStyle(pin).position === 'absolute' && pin.getBoundingClientRect().width >= 24,
        ),
      '收纳图钉有独立热区且不占用标题列',
    )
    await setUi('en-US')
    checked(
      (await find('.st-licenses strong')).innerText === 'Personal Use License' &&
        all('.st-licenses summary')[0].innerText === 'Full text in English' &&
        !!(await find('.st-licenses > p', 'prior written organizational permission')) &&
        !!(await find('.st-licenses > p', 'prior written commercial permission')),
      '英文关于页优先展示英文全文，含两类书面授权',
    )
    await click('.st-licenses summary', 'Full text in English')
    const licenseText = await find('.st-licenses details[open] pre', '4.4 Commercial SaaS')
    checked(
      licenseText.closest('details').lang === 'en' &&
        licenseText.textContent.includes('6.3 The Chinese and English texts') &&
        !licenseText.textContent.includes('6.3 中文和英文'),
      '英文条款独立可读至第六节',
    )
    await click('.st-licenses summary', 'Full text in English')
    checked(
      (await find('.st-about', 'Check for updates')).innerText.includes('Yang Weixin') &&
        updateResult.innerText.includes(restartedSettings ? 'Cannot verify' : '77.42.1'),
      '关于页切换英文时保留并翻译本次结果',
    )
    checked(
      (await find('#st-tab-channels')).innerText.includes('Claw') &&
        localStorage.getItem(languageKey) === 'en-US' &&
        (await find('.sa-nav', 'Cases')).innerText.includes('Projects'),
      '英文设置与项目入口生效，语言只写本机偏好',
    )
    await setUi('ja-JP')
    checked(
      !!(await find('.sa-nav', '案件一覧')) && draftInput.value === '青禾案进度怎么样了？',
      '日文切换不改变中文交办',
    )
    await find('.st-about', '更新を確認')
    checked(
      (await find('.st-licenses strong')).innerText === '個人利用ライセンス' &&
        !!(await find('.st-licenses > p', '商用利用の書面許諾')),
      '日语提示同步更新商业授权范围',
    )
    await moveSetting('Home', 'workspace')
    checked(!!(await find('.st-space')), '日语关于页可用键盘返回工作区设置')
    await click('#st-tab-cli')
    await input('[data-testid="cli-guide-search"]', 'channel.bind')
    const localizedCommand = await find('.cli-guide-detail', 'branchId')
    checked(
      !localizedCommand.innerText.includes('仅演示区') &&
        localizedCommand.innerText.includes('roleId') &&
        !!(await find('[data-command="channel.bind"]')),
      '日文 CLI 保留命令和机器字段',
    )
    await setUi('zh-CN')
    await input('[data-testid="cli-guide-search"]', '')
    const targetMatter = (await api('matter.list')).find(
      (m) => m.name.includes('青禾') && m.status === 'active',
    )
    const scope = { id: targetMatter.id, branchId: targetMatter.branches.find((b) => !b.done).id }
    const messageBind = (
      await api('channel.bind', {
        ...scope,
        revision: targetMatter.revision,
        roleId: 'research',
        kind: 'claw',
        label: '桌面虚构来件',
        hours: 1,
        confirm: true,
      })
    ).binding
    const message = await api('channel.simulate', {
      bindingId: messageBind.bindingId,
      requestId: 'qa-' + messageBind.bindingId,
      text: '虚构的只读消息记录',
    })
    await click('#st-tab-channels')
    await find('.ch-card', '虚构的只读消息记录')
    const entry = await find('.ch-instruction textarea')
    const priorTasks = (await api('agent.list', { id: scope.id })).tasks.length
    checked(
      !entry.value && (await api('app.snapshot')).channelPending === 1 && all('.ch-secret').length === 0,
      '来件待核，不能预填指令或回显一次性凭证',
    )
    await input('.ch-instruction textarea', '仅核对日期')
    await click('#st-tab-workspace')
    await click('.sa-inbox-alert', '来件待核')
    await wait(() => {
      const box = all('.ch-instruction textarea')[0]?.getBoundingClientRect()
      return (
        document.activeElement?.matches('.ch-card[data-pending]') &&
        box &&
        box.top >= 0 &&
        box.bottom <= innerHeight
      )
    }, '来件待核跳转至本人交办输入框所在的待核项')
    checked(
      (await find('.ch-instruction textarea')).value === '仅核对日期',
      '从顶部来件回到本人核对，未发送的指令仍在',
    )
    await click('.ch-card button', '忽略来件')
    await wait(
      async () =>
        (await api('channel.list')).messages.find((v) => v.receiptId === message.receiptId)?.state ===
        'dismissed',
      '忽略的回执',
    )
    await wait(() => !all('.sa-inbox-alert').length, '来件计数已核对')
    await api('channel.revoke', { bindingId: messageBind.bindingId, confirm: true })
    checked(
      (await api('agent.list', { id: scope.id })).tasks.length === priorTasks &&
        (await api('matter.get', { id: scope.id })).revision === targetMatter.revision,
      '忽略和撤销不写入任务或案卷',
    )
    await click('.st-tabs button', '外部办理')
    const launcher = await find('.oa-command', 'SUITAGENT_HOME=')
    const cliPaths = await bridge.invoke('cli_location')
    checked(
      launcher.innerText.includes(cliPaths.executable) &&
        launcher.innerText.includes(cliPaths.home) &&
        launcher.innerText.includes('--delegated --protocol=1 mcp serve'),
      '受限助理的启动参数指向同包 CLI 与当前工作区',
    )
    const priorBinding = await api('connector.get')
    const targetBinding = priorBinding.profile === 'native' ? 'demo' : 'partner'
    await click('.oa-options button', targetBinding === 'demo' ? '模拟律所 A' : '模拟律所 B')
    await click('.oa-ops button', '测试连接')
    const probed = await find('.oa-demo', '19 缺卷')
    checked(
      probed.innerText.includes('2025-11-25') &&
        (await api('connector.get')).profile === priorBinding.profile,
      '本机 stdio MCP 探测含缺卷，探测本身不切换绑定',
    )
    await click('.oa-ops button', '绑定此系统')
    await find('.oa-settings', '已绑定')
    const newBinding = await api('connector.get')
    checked(
      newBinding.profile === targetBinding && newBinding.revision === priorBinding.revision + 1,
      '切换到选定的模拟律所并增加绑定版本',
    )
    await click('.st-tabs button', '高级')
    const current = await api('capabilities')
    const loc = await bridge.invoke('cli_location')
    const guide = await find('.cli-guide-count', current.operations.length + ' 项命令')
    checked(
      guide &&
        !!loc.executable &&
        !!loc.home &&
        all('.cli-guide-examples code').some(
          (n) => n.innerText.includes(' --demo matter list') && n.innerText.includes('SUITAGENT_HOME'),
        ),
      '设置中的 CLI 数量与内核一致并定位随包示例',
    )
    await click('.cli-guide-jump')
    checked(
      document.activeElement === all('.cli-guide-search input')[0] &&
        all('.st-title')[0].getBoundingClientRect().top >= 0,
      '从高级入口直达搜索并保留设置标题',
    )
    await input('[data-testid="cli-guide-search"]', 'connection.generate')
    await find('.cli-guide-detail', 'approvalId')
    checked(
      all('[data-command]').length === 1 && all('.cli-guide-detail')[0].innerText.includes('sourceStamp'),
      '高级帮助可按命令核对预览参数',
    )
    await input('[data-testid="cli-guide-search"]', 'settings.sidebar')
    await find('[data-command="settings.sidebar.update"]')
    checked(all('[data-command]').length === 2, '侧栏操作随协议目录显示')
    await click('.st-back')
    checked(
      (await find('.ah-compose textarea')).value === '青禾案进度怎么样了？',
      '从设置返回保留首页未发出的交办',
    )
    const sidebar = await api('settings.sidebar.get')
    if (sidebar.hidden.includes('calendar')) {
      checked(
        !all('.sa-nav [data-page=calendar]').length &&
          sidebar.hidden.includes('files') &&
          !all('.sa-recent').length,
        '重启保留上一轮侧栏偏好和 CLI 更新',
      )
      await click('.sn-trigger')
      await click('.sn-more .sn-open', '工作日历')
      checked(
        !!all('.sa-calendar-wrap').length && !all('.sa-nav [data-page=calendar]').length,
        '从更多访问隐藏页不重新固定',
      )
      await click('.sn-trigger')
      await click('.sn-more .sn-manage')
      await click('.sn-settings button', '恢复默认')
      await find('.sa-nav [data-page=calendar]')
      checked(
        !!all('.sa-recent').length && !(await api('settings.sidebar.get')).hidden.length,
        '恢复默认显示全部入口',
      )
      await click('.sa-nav button', 'Agent 首页')
    } else {
      await click('.sn-trigger')
      await click('.sn-more .sn-manage')
      await click('.sn-options button', '工作日历')
      await wait(() => !all('.sa-nav [data-page=calendar]').length, '收起日历')
      await click('.sn-options button', '最近更新')
      await wait(() => !all('.sa-recent').length, '隐藏最近更新')
      checked(!(await api('settings.sidebar.get')).showRecent, '页面修改只在当前工作区生效')
      await click('.sn-options button', '最近更新')
      await find('.sa-recent button', '青禾')
      await click('.sn-trigger')
      await click('.sn-more .sn-open', '工作日历')
      await find('.sa-calendar-wrap')
      await click('.sn-trigger')
      await click('.sn-more [data-page=calendar] .sn-pin')
      await find('.sa-nav [data-page=calendar]')
      checked(!all('.sn-more').length, '从更多把日历放回侧栏')
      await click('.sa-nav [data-page=calendar] .sn-pin')
      await wait(() => !all('.sa-nav [data-page=calendar]').length, '收进更多')
      await click('.sa-nav button', '助理任务')
      await click('.ag-roles button', '管理岗位')
      const field = await find('.role-settings-editor input')
      const originalName = field.value
      await input('.role-settings-editor input', '案管验收岗位')
      await click('.st-tabs button', '工作区')
      await click('.st-switch')
      await find('.role-settings-editor')
      checked(
        field.value === '案管验收岗位' && !!all('.sa-profile')[0].innerText.includes('演示'),
        '换区时阻止丢失岗位偏好',
      )
      await click('.sa-nav button', 'Agent 首页')
      await pause(240)
      await bridge.invoke('qa_try_close')
      await find('.role-settings-editor')
      checked(field.value === '案管验收岗位', '原生关闭保护保留岗位设置')
      await click('.role-settings-actions button', '保存岗位')
      await wait(
        async () => (await api('agent.roles')).roles.some((r) => r.name === '案管验收岗位'),
        '新岗位保存',
      )
      await click('.sa-nav button', '助理任务')
      await find('.ag-roles', '案管验收岗位')
      await click('.ag-roles button', '管理岗位')
      await wait(() => !field.disabled, '岗位载入完成')
      await input('.role-settings-editor input', originalName)
      await click('.role-settings-actions button', '保存岗位')
      await wait(
        async () => !(await api('agent.roles')).roles.some((r) => r.name === '案管验收岗位'),
        '恢复岗位',
      )
      checked(true, '岗位修改在设置保存并回到任务页生效')
      await click('.sa-nav button', 'Agent 首页')
    }
    const beforeQuery = (await api('agent.list')).tasks.length
    await click('.ah-send')
    await find('.ah-response', '保全')
    checked((await api('agent.list')).tasks.length === beforeQuery, '首页直接查到一审与保全，查询不派工')
    await click('.sa-nav button', '今日工作')
    await find('.sa-page-heading', '今日工作')
    await click('.sa-bell')
    await find('.sa-reminders', '演示已隔离')
    checked(!all('.sa-reminders button').length, '演示区不提供系统通知授权入口')
    await click('.st-back')
    let blocked = false
    try {
      await api('reminders.enable')
    } catch {
      blocked = true
    }
    checked(blocked, '演示区从原生接口拒绝安排系统通知')
    const start = await api('matter.list')
    checked(start.length === 4 && start.flatMap((x) => x.branches).length === 5, '四件五条')
    await click('.sa-settings-link')
    await click('.st-tabs button', '模型与 Agent')
    await find('.cn-section-head', '已保存的接入')
    const rows = (await api('connection.list')).profiles
    if (!rows.length) {
      await click('.cn-quick button', 'OpenAI')
      await find('.cn-inspect', 'Responses')
      const password = await find('dialog.cn-dialog input[type=password]')
      checked(password.autocomplete === 'new-password' && !password.value, '预设识别协议，口令控件为空')
      await input('dialog.cn-dialog input[type=password]', 'fixture-session-only')
      await input('dialog.cn-dialog input[placeholder*="手动填写"]', 'sample')
      await click('.cn-dialog-foot .cn-primary', '保存')
      await find('.cn-row', '当前会话')
      const config = (await api('connection.list')).profiles
      checked(
        config.length === 1 &&
          config[0].keyState === 'session' &&
          config[0].hasKey &&
          !JSON.stringify(config).includes('fixture-session-only'),
        '原生会话凭据不回显',
      )
      await click('.cn-route button', '设置')
      await input('.cn-route-editor select', config[0].id)
      await click('.cn-route-editor .cn-actions button', '保存设置')
      await click('.cn-route-editor .cn-actions button', '确认更改')
      await wait(() => !all('.cn-route-editor').length, '岗位模型已保存')
      const roleChoice = (await api('connection.routes')).routes
      checked(
        roleChoice.length === 1 &&
          roleChoice[0].profileId === config[0].id &&
          roleChoice[0].model === 'sample' &&
          roleChoice[0].state === 'ready',
        '岗位默认模型与服务版本绑定',
      )
      await click('.cn-actions button', '试答')
      await find('dialog.cn-notice', '仅回复 OK')
      const cancelTrial = await find('dialog.cn-notice footer button', '取消')
      const confirmTrial = await find('dialog.cn-notice footer .cn-action')
      checked(
        getComputedStyle(confirmTrial).backgroundColor !== getComputedStyle(cancelTrial).backgroundColor,
        '模型试答需要确认，主操作与取消按钮有明确区分',
      )
      await click('dialog.cn-notice footer button', '取消')
      checked((await api('connection.list')).profiles[0].status === 'saved', '试答取消后仍为仅保存')
      await click('.cn-actions button', '编辑')
      checked(!(await find('dialog.cn-dialog input[type=password]')).value, '重新编辑不回填旧密钥')
      await click('.cn-dialog-foot button', '取消')
    } else {
      checked(
        rows.length === 1 && rows[0].keyState === 'missing' && !rows[0].hasKey,
        '独立重启后仅有配置，会话密钥已清空',
      )
      await find('.cn-warning', '密钥不可用')
      const savedChoice = (await api('connection.routes')).routes[0]
      checked(
        savedChoice?.state === 'unavailable' && savedChoice.model === 'sample',
        '会话密钥失效时保留岗位选择但禁止自动回退',
      )
      await click('.cn-route button', '设置')
      checked(
        (await find('.cn-route-editor select')).value === '__expired__' &&
          (await find('.cn-route-editor .cn-actions button', '保存设置')).disabled,
        '失效推荐不能误保存成空白',
      )
      await input('.cn-route-editor select', '')
      await click('.cn-route-editor .cn-actions button', '保存设置')
      await click('.cn-route-editor .cn-actions button', '确认更改')
      await wait(() => !all('.cn-route-editor').length, '本人明确清除推荐')
      checked(!(await api('connection.routes')).routes.length, '清除推荐不移除服务')
      await click('.cn-actions button', '移除')
      await click('dialog.cn-notice footer button', '确认移除')
      await find('.cn-empty', '还没有接入')
      checked(!(await api('connection.list')).profiles.length, '移除接入后配置为空')
    }
    await click('.sa-nav button', '今日工作')
    const savedDraft = await api('draft.list', { id: start[0].id })
    if (savedDraft.drafts.length) {
      const carried = await api('library.scan', { id: start[0].id })
      const renamed = carried.items.find((i) => i.path === '00 收件/补件核对.txt')
      checked(
        renamed?.favorite &&
          renamed?.tags?.includes('待跟进') &&
          carried.views.some((v) => v.name === '跟进清单'),
        '重启后标注、筛选和重命名结果保留',
      )
      await click('.sa-nav button', '助理任务')
      await find('.ag-task', '文书')
      const taskSet = (await api('agent.list', { id: start[0].id })).tasks
      checked(
        taskSet.length === 2 &&
          taskSet.some((t) => t.status === 'accepted') &&
          taskSet.some((t) => t.status === 'review'),
        '重启后岗位任务和本人采用状态保留',
      )
      await input('.ag-search input', '云岚')
      await click('.ag-case button', '快看')
      checked((await find('.drawer')).innerText.includes('云岚'), '助理页能搜索和快速查案')
      await click('.drawer .sa-icon[aria-label="关闭"]')
      await click('.ag-case button', '进入')
      await find('.sa-case h1', '云岚')
      checked(true, '助理页进入对应单案工作台')
      await click('.sa-nav button', '助理任务')
      await click('.ag-task', '文书')
      await click('.ag-detail-actions button', '确认采用')
      checked(
        (await find('.ag-confirm .dm-context')).innerText.includes('处来源'),
        '写入前可见当前案、程序及来源数量',
      )
      checked(document.activeElement?.innerText === '返回', '复核弹窗默认焦点不写入')
      await click('.ag-confirm button', '返回')
      checked(!all('.ag-confirm .dm-context').length, '返回不采用，仍可重新核对')
      await click('.ag-detail-actions button', '确认采用')
      await click('.ag-confirm button', '确认写入')
      await find('.ag-error', '案卷已变化')
      checked(
        (await api('agent.list', { id: start[0].id })).tasks.find((t) => t.roleId === 'writer').status ===
          'review',
        '期间改过案情，旧成果不直接采纳',
      )
      await click('.sa-nav button', '今日工作')
      const recoverFile = savedDraft.drafts[0]
      checked(
        savedDraft.drafts.length === 1 && recoverFile.path === '本机验收答复.docx',
        '重新启动后仅出现尚未保存的恢复稿',
      )
      await click('.sa-recent button', '青禾')
      await click('.sa-sectiontabs button', '文书写作')
      await click('.sa-editor-salvage button', '恢复编辑')
      await find('.sa-editor-workspace', '未提交的补充意见')
      await find('.sa-editor-meta', '已恢复本机暂存')
      const original = await api('file.read', { id: start[0].id, path: recoverFile.path })
      checked(
        !original.text.includes('未提交的补充意见') && original.text.includes('外部新增内容'),
        '恢复编辑没有替换原卷中的外部版本',
      )
      await click('.sa-editor-warning button', '对照外部稿')
      await find('.sa-editor-diff', '未提交的补充意见')
      await find('.sa-editor-diff', '外部新增内容')
      checked(true, '重启后可对照本机暂存与外部稿')
      await click('.sa-editor-diff button', '关闭')
      await click('.sa-editor-warning button', '另存当前内容')
      await click('.sa-editor dialog button', '仍然另存')
      await find('.sa-editor-meta', '已保存')
      const copyPath = (await find('.sa-editor-path')).innerText
      const old = await api('file.read', { id: start[0].id, path: recoverFile.path })
      const copy = await api('file.read', { id: start[0].id, path: copyPath })
      checked(
        old.version === original.version &&
          copy.text.includes('未提交的补充意见') &&
          copyPath !== recoverFile.path,
        '冲突后另存副本，外部文件原样保留',
      )
      const left = (await api('draft.list', { id: start[0].id })).drafts
      checked(!left.length, '保存完毕清理该份恢复草稿')
      await click('.sa-sectiontabs button', '全案概览')
      await click('.fi-entry')
      await click('.fi-actions button', '按原号查回执')
      const receipt = await find('.fi-receipt', 'DEMO-')
      const ledgerBefore = await api('matter.get', { id: start[0].id })
      checked(
        receipt.innerText.includes('尚未记入原案') && ledgerBefore.revision === start[0].revision,
        '重启后按原号查回收件回执，查验不记工作',
      )
      await click('.fi-actions button', '将回执记入原案')
      await find('.fi-receipt', '已登记至工作记录')
      const ledgerAfter = await api('matter.get', { id: start[0].id })
      checked(
        ledgerAfter.records.length === ledgerBefore.records.length + 1 &&
          ledgerAfter.records[0].note.includes('DEMO-') &&
          JSON.stringify(ledgerAfter.branches) === JSON.stringify(ledgerBefore.branches) &&
          JSON.stringify(ledgerAfter.engagement) === JSON.stringify(ledgerBefore.engagement),
        '仅独立确认后登记一条回执，不改进度和立案状态',
      )
      await click('.fi-actions button', '关闭')
      // The CLI left one returned calendar appointment in this isolated profile.
      await click('.sa-nav button', '今日工作')
      await click('.sa-exchange-link', '1 项待核')
      const suggestion = await find('.sa-cal-exchange-item', '初次咨询')
      const beforeMove = (await api('calendar.list')).find((e) => e.title === '初次咨询')
      const pendingMove = (await api('calendar.exchange.list'))[0]
      checked(
        suggestion.innerText.includes('外部建议') &&
          pendingMove.original.start === beforeMove.start &&
          pendingMove.proposed.start !== beforeMove.start,
        '今日工作的待核入口可打开 CLI 读入的改期建议，尚未变更原安排',
      )
      await click('.sa-cal-exchange-item button', '采纳建议')
      checked(
        (await api('calendar.list')).some((e) => e.id === beforeMove.id && e.start === beforeMove.start),
        '采纳前仍须本人明确确认',
      )
      await click('.sa-cal-exchange-item button', '本人确认')
      await find('.sa-cal-exchange-body', '没有待核变化')
      checked(
        (await api('app.snapshot')).exchangePending === 0 &&
          (await api('calendar.list')).some(
            (e) => e.id === beforeMove.id && e.start === pendingMove.proposed.start,
          ),
        '确认后一次改期，清空待核计数',
      )
      // Select a real paragraph in the original DOCX, then make a human edit.
      const path = '02 文书/答复稿-v2.docx'
      const currentDoc = await api('file.read', { id: ledgerAfter.id, path })
      const ref = ledgerAfter.records.find(
        (x) => x.reference?.page === 2 && x.reference.path.endsWith('.pdf'),
      ).reference
      const quote = '三、据此，买方已签收全部设备并完成技术验收。'
      const changedQuote = '三、回单仅证明买方签收，技术验收情况仍待核实。'
      const prompt = '本机核对签收与技术验收'
      const seeded = await api('agent.assign', {
        id: ledgerAfter.id,
        branchId: ledgerAfter.branches[0].id,
        roleId: 'research',
        requestId: 'native-selection',
        prompt,
        correction: { path, version: currentDoc.version, quote },
        reference: { path: ref.path, page: 2, version: ref.version },
      })
      await click('.sa-nav button', '助理任务')
      await click('.ag-toolbar button', '全部案件')
      await click('.ag-toolbar button', '进行中')
      await click('.ag-task', prompt)
      await click('.ag-detail-actions button', '本地执行')
      await find('.ag-detail-actions button', '认可本段建议')
      // A deep link from Today must also reveal a task older than the visible queue.
      for (let i = 0; i < 11; i++) {
        await api('agent.assign', {
          id: ledgerAfter.id,
          branchId: ledgerAfter.branches[0].id,
          roleId: 'manager',
          requestId: 'queue-' + i,
          prompt: '虚构清点任务 ' + i,
        })
      }
      await click('.sa-nav button', '今日工作')
      await click('button[aria-label="刷新案卷"]')
      await click('.sa-agent-review', prompt)
      await wait(() => all('.ag-task').length >= 12, '长队列加载')
      const currentTask = await find('.ag-task[aria-current=true]', prompt)
      const taskList = await find('.ag-task-list')
      const proofAction = await find('.ag-detail-actions button', '认可本段建议')
      proofAction.scrollIntoView({ block: 'center' })
      await wait(() => {
        const item = currentTask.getBoundingClientRect()
        const list = taskList.getBoundingClientRect()
        return (
          taskList.scrollHeight > taskList.clientHeight &&
          item.top >= Math.max(0, list.top) - 1 &&
          item.bottom <= Math.min(innerHeight, list.bottom) + 1
        )
      }, '从今日工作定位长任务列')
      checked(
        (await find('.ag-detail')).innerText.includes(prompt) &&
          (await find('.ag-sidebar')).getBoundingClientRect().top >= 0,
        '滚到复核时，案件、长列表中的当前任务和详情同时可见',
      )
      await click('.ag-detail-actions button', '认可本段建议')
      const draftPassage = await find('.dm-passage', quote)
      const originalPassage = await find('.dm-passage', '仅确认收货数量')
      checked(
        draftPassage.innerText.includes('原稿选段') &&
          originalPassage.innerText.includes('原页摘录 · 第 2 页') &&
          originalPassage.innerText.includes('技术验收另行办理') &&
          originalPassage.getBoundingClientRect().left > draftPassage.getBoundingClientRect().right,
        '认可建议前并排核对第 3 段与回单第 2 页摘录',
      )
      checked(document.activeElement?.innerText === '返回', '选段复核默认焦点为返回')
      await click('.dm-proof summary', '查看本次助理结果')
      await find('.dm-proof details .ag-quote', prompt)
      await click('.dm-proof summary', '查看本次助理结果')
      await click('.ag-confirm button', '确认登记建议')
      await find('.ag-correction-proof', '尚未登记改稿')
      checked(
        (await api('file.read', { id: ledgerAfter.id, path })).version === currentDoc.version,
        '认可原页建议时不代改 Word',
      )
      await click('.ag-detail button', '定位原稿选段')
      await find('.sa-editor-located', '已定位任务选段')
      const correctionEditor = await find('.sa-editor [contenteditable="true"]')
      correctionEditor.focus()
      const replace = new InputEvent('beforeinput', {
        cancelable: true,
        bubbles: true,
        inputType: 'insertText',
        data: changedQuote,
      })
      if (correctionEditor.dispatchEvent(replace)) document.execCommand('insertText', false, changedQuote)
      await find('.sa-editor-meta', '未保存')
      await click('.sa-editor-actions button', '保存')
      await find('.sa-editor-meta', '已保存')
      await click('.sa-nav button', '助理任务')
      await click('.ag-correction-proof button', '核对已保存的改稿')
      await find('.ag-correction-proof blockquote', changedQuote)
      await click('.ag-correction-proof button', '确认登记改稿')
      await find('.ag-correction-proof', '本人已登记改稿')
      const proof = (await api('agent.list', { id: ledgerAfter.id })).tasks.find(
        (t) => t.taskId === seeded.taskId,
      ).correctionReceipt
      checked(
        proof.recordId && proof.after.quote === changedQuote && proof.after.version !== currentDoc.version,
        '人工修改原稿后登记，记录绑定改后版本及文字',
      )
      await click('.ag-detail button', '定位改后选段')
      await find('.sa-editor-located', '已定位任务选段')
      await click('.sa-editor-actions button', '交助理核对选段')
      checked(
        (await find('.ag-reference', changedQuote)).innerText.includes(path),
        '从 Word 把实际选区和原案路径直接带回交办，尚未发起下一轮',
      )
      report.corrected = {
        id: ledgerAfter.id,
        path,
        recordId: proof.recordId,
        version: proof.after.version,
        quote: changedQuote,
      }
      const personal = (op, params = {}) => bridge.invoke('dispatch', { demo: false, op, params })
      await click('.sa-bell')
      await click('.st-switch', '切换到个人工作区')
      await find('.sa-profile', '个人工作区')
      checked(!(await personal('matter.list')).length, '空白个人工作区与四宗演示案分开')
      await click('.sa-bell')
      await find('.sa-reminders', '未启用')
      checked(!(await personal('reminders.status')).enabled, '个人工作区默认不启用系统通知')
      await click('.st-back')
      await click('.sa-topbar button', '新建事项')
      await input('dialog input[name=name]', '虚构异议事项')
      await input('dialog input[name=client]', '虚构委托方')
      await input('dialog input[name=branchName]', '沟通')
      ;(await find('dialog form')).requestSubmit()
      await find('.sa-case h1', '虚构异议事项')
      const [one] = await personal('matter.list')
      checked(!one.accepted && one.branches.length === 1, '启动案件时只建档，受托状态单独确认')
      await click('.sa-case button', '确认受托')
      await find('.sa-meta', '已受托')
      const after = await personal('matter.get', { id: one.id })
      checked(
        after.accepted &&
          JSON.stringify(after.engagement) === JSON.stringify(one.engagement) &&
          after.path === one.path,
        '原卷确认受托，签约、收款和律所状态不变',
      )
      await bridge.invoke('qa_drop')
      await click('.sa-nav button', 'Agent 首页')
      await find('.ah-compose[data-drop-ready="true"] textarea')
      checked(!all('.ah-files').length, '案内拖入没有穿透到首页')
      await bridge.invoke('qa_drop')
      await find('.ah-files', '新交办材料.txt')
      checked(!(await personal('agent.list')).tasks.length, '测试拖入到达原生监听，预览时未派工')
      await click('.ah-pick .ah-choice button', '虚构异议事项')
      await input('.ah-compose textarea', '核对回单签收情况')
      await click('.ah-send')
      await find('.ah-job', '待我复核')
      const intakeJob = (await personal('agent.list')).tasks[0]
      await find('.ah-answer blockquote', '原文')
      const versionChip = await find('.ah-answer .sa-source-version')
      checked(!versionChip.innerText.includes('sha256:'), '首页收起原件版本并突出原文')
      versionChip.click()
      await find('.ah-answer .sa-source-version', intakeJob.sources[0].version)
      checked(true, '展开版本与任务来源的原件摘要一致')
      checked(
        intakeJob?.id === one.id &&
          intakeJob.sources[0].path === '00 收件/新交办材料.txt' &&
          intakeJob.status === 'review' &&
          (await personal('matter.get', { id: one.id })).revision === after.revision,
        '发送后收件到原卷，岗位助理携出处交回，未擅自改案情',
      )
      await click('.sa-nav button', '专项管理台')
      await click('.pr-intro button', '用银行模板开始')
      await input('.pr-create input[placeholder*=批量案件]', '虚构清册')
      await click('.pr-footer button', '创建专项')
      await click('.pr-toolbar button', '导入清册')
      await click('dialog button', '虚构示例')
      await click('dialog button', '解析并预演')
      await click('dialog .sa-sheet-check', '我已核对')
      await click('dialog button', '确认导入')
      await input('select[aria-label="17关联案卷"]', one.id)
      await input('input[aria-label="17 委托金额"]', '0')
      checked((await find('.pr-row-actions button', '办结')).disabled, '必经节点未完成时禁止办结')
      await click('.sa-nav button', '今日工作')
      await bridge.invoke('qa_try_close')
      await find('.pr-unsaved', '未保存')
      checked(all('.pr-table tbody tr').length === 3, '关窗保留未保存的专项行和关联')
      await click('.pr-node input')
      await click('.pr-row-actions button', '办结')
      await click('dialog .pr-dialog button', '确认')
      await click('.pr-actions button', '保存修改')
      await find('.pr-actions button', '已保存')
      const sheet = (await personal('project.list'))[0]
      const stored = await personal('project.get', { id: sheet.id })
      checked(
        stored.rows[0].closed &&
          stored.rows[0].matterId === one.id &&
          stored.rows[0].values[stored.fields[0].id] === '0' &&
          sheet.missingCount === 2 &&
          stored.rows[2].code === '19',
        '保留缺卷和 0 值，提醒节点不挡办结',
      )
      await click('.pr-toolbar button', '批量操作')
      await input('.sa-sheet-form select', 'update')
      await input('.sa-sheet-form section:nth-child(2) select', stored.fields[0].id)
      await input('.sa-sheet-form section:nth-child(2) input', '42')
      await click('.sa-sheet-form button', '选择本页')
      const rowsForUpdate = all('.sa-sheet-table input[type=checkbox]')
      checked(
        rowsForUpdate.length === 3 &&
          rowsForUpdate[0].disabled &&
          !rowsForUpdate[0].checked &&
          rowsForUpdate.slice(1).every((e) => e.checked),
        '选择本页只勾选可更新行，跳过已办结的 17',
      )
      await click('dialog button', '预览所选')
      await find('.sa-sheet-section', '将修改 2 个单元格')
      await click('.sa-sheet-footer button', '确认更新')
      await wait(() => !all('.sa-sheet-form').length, '批量更新完成')
      const changed = await personal('project.get', { id: sheet.id })
      checked(
        changed.rows.map((row) => row.values[stored.fields[0].id]).join(',') === '0,42,42' &&
          changed.rows[0].closed &&
          changed.rows[0].matterId === one.id,
        '确认批量更新后仅改所选单元格，已结案的金额、关联及办结状态保留',
      )
      checked(
        (await api('matter.list')).length === 4 && !(await api('project.list')).length,
        '个人工作不改变演示工作区',
      )
      await click('.sa-bell')
      await click('.st-switch', '切换到演示工作区')
      await find('.sa-profile', '演示工作区')
      report.version = (await api('capabilities')).version
      report.ok = report.errors.length === 0
      restoreDesk()
      if (oldDisplay === null) localStorage.removeItem(displayKey)
      else localStorage.setItem(displayKey, oldDisplay)
      await bridge.invoke('qa_completed', { report })
      return
    }
    await click('.sa-nav button', '案件总表')
    await find('.pf-root', '青禾设备采购争议')
    await click('.pf-root button', '打开全案')
    await find('.sa-case')
    if (!all('.sa-case h1')[0].innerText.includes('青禾')) await click('.sa-recent button', '青禾')
    await find('.sa-branch', '保全')
    checked(all('.sa-branch').length === 2, '全案同屏显示一审和保全')
    await click('.sa-attention summary')
    await input('.sa-attention textarea', '核对是否申请补充鉴定')
    await click('.sa-nav button', '今日工作')
    await bridge.invoke('qa_try_close')
    await find('.sa-attention summary', '未保存')
    checked(
      (await find('.sa-attention textarea')).value === '核对是否申请补充鉴定',
      '关窗先回到未保存的个人关注并保留内容',
    )
    await click('.sa-attention button', '保存个人关注')
    await find('.sa-attention summary', '待我决定')
    await click('.sa-attention summary', '待我决定')
    await click('.sa-nav button', '今日工作')
    await click('.sa-actionrow .sa-row-body', '核对是否申请补充鉴定')
    checked(
      (await find('.sa-attention[open] textarea')).value === '核对是否申请补充鉴定' &&
        (await api('matter.get', { id: start[0].id })).revision === start[0].revision,
      '今日工作回到对应程序，个人决定未写入案卷台账',
    )
    await click('.sa-attention button', '标记决定已处理')
    await wait(
      () => !all('.sa-attention summary').some((e) => e.innerText.includes('待我决定')),
      '已处理个人决定',
    )
    await click('.fi-entry')
    await click('.fi-sources label', '回单')
    await click('.oa-toggle')
    await input('.oa-create input', '核对助理')
    await click('.oa-create button', '生成交接凭证')
    const maskedGrant = await find('.oa-secret input')
    const grants = await api('handoff.list', { id: start[0].id })
    checked(
      maskedGrant.type === 'password' &&
        maskedGrant.value.startsWith('sa-intake-') &&
        grants.length === 1 &&
        grants[0].count === 1 &&
        !JSON.stringify(grants).includes(maskedGrant.value),
      '单案凭证默认遮挡，授权列表不返回凭证',
    )
    await click('.oa-lease button', '撤销授权')
    await wait(() => !all('.oa-lease,.oa-secret').length, '撤销单案授权')
    checked(!(await api('handoff.list', { id: start[0].id })).length, '撤销后内核与桌面均不再列出授权')
    await click('.oa-toggle')
    await input('.fi-compose input[placeholder*=相对方]', '虚构对方')
    await input('.fi-compose input[placeholder*=金额]', '虚构定价 8000 元')
    await input('.fi-compose input[placeholder*=本次代理]', '一审模拟代理')
    await click('.fi-lines button', '一审')
    checked(
      all('.fi-compose input[placeholder*=本次代理]')[0].value === '一审模拟代理',
      '同一程序重复点击不清空当前输入',
    )
    await click('.fi-actions button', '生成核对单')
    await find('.fi-badge', '待本人确认')
    checked((await find('.fi-actions button', '确认模拟收案')).disabled, '模拟收案核对前不能确认')
    await click('.fi-body label', '演练收件后丢失响应')
    await click('.fi-body label', '已核对本次收件方')
    await click('.fi-actions button', '确认模拟收案')
    await find('.fi-actions button', '按原号查回执')
    const pendingIntake = (await api('filing.list', { id: start[0].id }))[0]
    checked(
      pendingIntake.status === 'checking' &&
        !pendingIntake.receipt &&
        (await api('matter.get', { id: start[0].id })).revision === start[0].revision,
      '本机模拟收件中断进入待核，未修改原案',
    )
    await click('.fi-actions button', '关闭')
    await click('.sa-nav button', '案卷文件')
    await find('.ct-row', '补件说明')
    checked(
      all('.ct-row').filter((e) => e.innerText.includes('送货回单')).length >= 2,
      '跨案资料页列出同一内容的两份文件',
    )
    await click('.sa-recent button', '青禾')
    await click('.sa-sectiontabs button', '阅卷与办理')
    await wait(
      () =>
        all('.sr-file-open').filter((e) => e.innerText.includes('送货回单')).length === 2 &&
        all('.sr-library-nav nav button').some(
          (e) => e.innerText.includes('重复') && e.querySelector('.sr-count')?.textContent === '2',
        ),
      '当前卷已载入两份重复回单',
    )
    await click('.sr-library-nav nav button', '重复')
    await wait(() => all('.sr-file-open').length === 2, '查重仅两份回单')
    checked(
      all('.sr-file-open').every((e) => e.innerText.includes('送货回单')),
      '同内容查重保留两份独立路径',
    )
    await click('.sr-library-nav nav button', '所有材料')
    await click('.sr-file-open', '补件说明')
    await find('.sr-text', '调试记录')
    if (!all('.sr-inspector-body').length) await click('.sr-inspector-toggle', '整理标注')
    ;(await find('.sr-favorite input')).click()
    await wait(
      () =>
        all('.sr-favorite input')[0]?.checked &&
        all('.sr-inspector h3').some((x) => x.textContent.includes('未保存')),
      '星标已标为未保存',
    )
    await input('.sr-inspector input[placeholder="逗号分隔"]', '待跟进')
    await click('.sr-file-open', '客户转发')
    await find('.sr-title', '送货回单')
    await click('.sr-file-open', '补件说明')
    checked(
      (await find('.sr-inspector input[placeholder="逗号分隔"]')).value === '待跟进',
      '切换材料保留本卷未保存的标注',
    )
    await click('.sa-nav button', '今日工作')
    await find('.sa-page-heading', '今日工作')
    await bridge.invoke('qa_try_close')
    await find('.sr-title', '补件说明')
    await wait(() => all('.sr-inspector h3').some((x) => x.textContent.includes('未保存')), '原生标注保护')
    checked(all('.sr-favorite input')[0]?.checked, '切换材料与关窗保护后仍保留星标')
    await click('.sr-inspector button', '保存标注')
    await wait(() => all('.sr-file-open .dm-favorite [data-id=Star]').length > 0, '收藏文件显示主题星标')
    const marked = (await api('library.scan', { id: start[0].id })).items.filter(
      (i) => i.favorite || i.tags.includes('待跟进'),
    )
    checked(
      marked.length === 1 &&
        marked[0].path === '00 收件/补件说明.txt' &&
        marked[0].favorite &&
        marked[0].tags.includes('待跟进') &&
        all('.sr-favorite input')[0]?.checked &&
        all('.sr-inspector input[placeholder="逗号分隔"]')[0]?.value === '待跟进',
      '保存后星标和标签仅写入原选材料，内核与当前检查器一致',
    )
    await input('.sr-filter input', '待跟进')
    checked(all('.sr-file-open').length === 1, '标注可用于查找原件')
    await click('.sr-list-options button', '保存筛选')
    await input('dialog input[name=value]', '跟进清单')
    await click('dialog .primary', '保存筛选')
    await wait(() => document.querySelector('.sr-saved')?.textContent.includes('跟进清单'), '命名保存筛选')
    ;(await find('.sr-file-row input')).click()
    await click('.sr-list-actions button', '移动 / 改名')
    await input('dialog input[name=value]', '补件核对.txt')
    await click('dialog .primary', '预览移动')
    await find('dialog', '确认移动原件')
    checked(!!all('.sr-title')[0].textContent.includes('补件说明'), '整理预览未改原文件')
    await click('dialog .primary', '确认执行')
    await find('.sr-title', '补件核对.txt')
    await wait(() => all('.sr-file-open .dm-favorite [data-id=Star]').length > 0, '收藏文件显示主题星标')
    checked(
      (await api('file.excerpt', { id: start[0].id, path: '00 收件/补件核对.txt' })).text.includes(
        '调试记录',
      ),
      '原件移动后标注和内容一致',
    )
    await click('.sa-sectiontabs button', '全案概览')
    const n = all('.sa-opentab').length
    await click('.sa-topbar .sa-quiet', '快看')
    await input('.sa-searchinput input', '云岚')
    await click('.sa-sresults button', '快看')
    await find('dialog.drawer', '云岚')
    await click('.drawer button', '记工作')
    await input('textarea[name=note]', '桌面测试回电 15 分钟')
    await input('input[name=minutes]', '15')
    await click('dialog form button', '保存记录')
    await wait(() => !document.querySelector('dialog[open]'), '提交并收起')
    checked(
      all('.sa-opentab').length === n && all('.sa-case h1')[0].innerText.includes('青禾'),
      '记完回电返回原案，不多开标签',
    )
    const after = await api('matter.list')
    checked(
      after[0].revision === start[0].revision &&
        after[1].revision === start[1].revision + 1 &&
        after[1].records[0].minutes === 15,
      '云岚增加一次，青禾未动',
    )
    report.requestId = after[1].records[0].requestId
    await click('.sa-branch .sa-titlelink', '保全')
    await click('.sa-nav button', '案件总表')
    await click('.pf-root button', '打开全案')
    await find('.sa-case h1', '青禾')
    checked((await find('.sa-sectiontabs select')).value === '', '总表打开全案清除旧程序焦点')
    await click('.sa-case-head button', '记工作')
    checked((await find('dialog select[name=branchId]')).value === '', '多程序记工作要求明确归属')
    await click('dialog form button', '取消')
    await click('.sa-nav button', '今日工作')
    await click('.sa-row-body', '核对答复稿')
    await find('.sa-review-dock', '答复稿 v2')
    await find('.sr-controls', '第 2 / 2 页')
    await wait(() => all('.sr-pdf-page canvas').some((c) => c.width > 50 && c.height > 100), 'PDF 原页绘制')
    checked(
      all('.sa-review-dock blockquote')[0].innerText.includes('完成技术验收'),
      '今日待办直达稿段与回单原页',
    )
    await input('.sa-review-dock textarea', '只签收数量，收窄技术验收表述。')
    await click('.sa-topbar .sa-quiet', '快看')
    await input('.sa-searchinput input', '云岚')
    await click('.sa-sresults button', '快看')
    await find('.drawer', '云岚')
    await click('.drawer .sa-icon[aria-label="关闭"]')
    checked(
      (await find('.sa-review-dock textarea')).value.includes('收窄') &&
        all('.sr-controls')[0].innerText.includes('第 2 / 2 页'),
      '临时快看保留复核意见和原页',
    )
    await click('.sa-review-dock .sa-icon')
    await click('.sr-excerpt button', '交给助理')
    await find('.ag-reference', '送货回单')
    checked((await find('.ag-page input')).value === '2', '从阅卷原件交办带入回单第 2 页')
    const firstBranch = start[0].branches[0].id
    const procedure = await find('select[aria-label=交办程序]')
    if (!procedure.value) await input('select[aria-label=交办程序]', firstBranch)
    checked(procedure.value === firstBranch, '助理交办明确绑定程序')
    await click('.ag-quick button', '核对材料')
    await input('.ag-block textarea', '核对回单签收与技术验收')
    await click('.ag-role-options label', '文书')
    await click('.ag-compose .ag-primary', '交办并')
    await wait(
      () => all('.ag-task').filter((e) => e.innerText.includes('待我复核')).length === 2,
      '两份待复核',
    )
    await click('.ag-task', '研究')
    await find('.ag-sources', '第 2 页')
    checked(
      (await api('matter.get', { id: start[0].id })).revision === start[0].revision,
      '多岗位结果仅是待核，未改台账',
    )
    await input('.ag-return textarea', '请重新核对签收二字')
    await click('.ag-return button', '退回并保留')
    await find('.ag-detail h3', '已退回')
    await click('.ag-detail-actions button', '重跑')
    await find('.ag-detail h3', '待我复核')
    const historyButton = await find('.ag-detail-actions button', '历史')
    checked(
      historyButton.disabled === (historyButton.parentElement.getAttribute('aria-busy') === 'true'),
      '重跑时历史与交办操作同步就绪',
    )
    await click('.ag-detail-actions button', '历史')
    const roleRuns = await wait(() => {
      const details = all('.ag-history details')
      return details.length === 2 && details
    }, '两版研究结果')
    for (const entry of roleRuns) entry.querySelector('summary').click()
    await wait(() => all('.ag-history .ag-output').length === 2, '两次结果均可展开')
    checked(
      (await find('.ag-history')).innerText.includes('重新核对签收') &&
        all('.ag-history .ag-output').every((v) => v.innerText.includes('验收')) &&
        all('.ag-history .sa-source-version').length === 2,
      '退回重跑保留意见、两版正文和原件版本',
    )
    await click('.sa-nav button', '今日工作')
    await click('.sa-agent-review', '研究')
    await find('.ag-detail h3', '研究')
    await click('.ag-detail-actions button', '确认采用')
    await click('.ag-confirm button', '确认写入')
    await find('.ag-detail h3', '已采用')
    const adopted = (await api('agent.list', { id: start[0].id })).tasks.find((t) => t.status === 'accepted')
    const registered = await api('matter.get', { id: start[0].id })
    checked(
      registered.revision === start[0].revision + 1 &&
        registered.records[0].id === adopted.recordId &&
        registered.records[0].reference.page === 2,
      '今日工作直达复核，确认登记一次并绑定原页',
    )
    report.assistant = adopted.taskId
    await click('.ag-word button', '另建 Word')
    await input('.ag-word input', '签收分析工作稿.docx')
    await click('.ag-word button', '确认新建')
    await find('.ag-word button', '打开工作稿')
    const wordFromAgent = await api('file.read', { id: start[0].id, path: '签收分析工作稿.docx' })
    checked(
      wordFromAgent.text.includes('待律师复核') &&
        wordFromAgent.text.includes(adopted.recordId) &&
        wordFromAgent.text.includes('页码：2'),
      '已采用的成果可另成 Word 工作稿，带回采用记录和物理页码',
    )
    await click('.ag-sources button', '第 2 页')
    await find('.sr-controls', '第 2 / 2 页')
    checked((await find('.sa-case h1')).innerText.includes('青禾'), '从结果返回青禾案卷原页')
    await click('.sa-sectiontabs button', '成果与复核')
    await click('.sa-review-row button', '对照复核')
    checked((await find('.sa-review-dock textarea')).value.includes('收窄'), '收起后按原复核项恢复意见')
    await input('.sa-review-dock input[name=owner]', '陈律师')
    await input('.sa-review-dock input[name=next]', '核对技术验收范围')
    await click('.sa-review-dock button', '确认退回')
    await find('.sa-review-row', '已退回')
    const q = await api('matter.get', { id: start[0].id })
    checked(
      q.branches[0].owner === '陈律师' &&
        q.branches[0].next === '核对技术验收范围' &&
        JSON.stringify(q.branches[1]) === JSON.stringify(start[0].branches[1]),
      '退回仅更新一审，保全不变',
    )
    await click('.sa-sectiontabs button', '全案概览')
    await click('.sa-case button', '庭期与期限')
    await input('dialog input[name=title]', '证据交换')
    await click('dialog button', '保存到原卷')
    await find('.sa-case .sa-appointment', '证据交换')
    await click('.sn-trigger')
    await click('.sn-more .sn-open', '工作日历')
    await find('.sa-cal-event', '证据交换')
    await click('.sa-cal-header button', '新建日程')
    await input('.sa-cal-dialog input[placeholder]', '初次咨询')
    await click('.sa-cal-dialog button', '保存日程')
    await find('.sa-cal-event', '初次咨询')
    const events = await api('calendar.list')
    checked(
      events.some((x) => x.title === '证据交换' && x.matterId === q.id) &&
        events.some((x) => x.title === '初次咨询' && !x.matterId),
      '日历同时呈现原案庭期和未建案咨询',
    )
    await click('.sa-cal-event', '证据交换')
    await find('dialog', '原案日程')
    await click('dialog button', '取消')
    checked(all('.sa-case h1')[0].innerText.includes('青禾'), '工作日历从正式日程返回原案')
    await click('.sa-sectiontabs button', '文书写作')
    await click('.sa-editor-recent button', '答复稿-v2.docx')
    await find('.sa-editor-workspace', '技术验收')
    await pause(380)
    const readyDraft = await find('.sa-editor [contenteditable="true"]')
    readyDraft.focus()
    const intro = '阅卷后补充。'
    const revise = new InputEvent('beforeinput', {
      cancelable: true,
      bubbles: true,
      inputType: 'insertText',
      data: intro,
    })
    if (readyDraft.dispatchEvent(revise)) document.execCommand('insertText', false, intro)
    await find('.sa-editor-meta', '未保存')
    await click('.sa-editor-actions button', '保存')
    await find('.sa-editor-meta', '已保存')
    const sampleDoc = await api('file.read', { id: q.id, path: '02 文书/答复稿-v2.docx' })
    checked(
      sampleDoc.text.includes(intro) && sampleDoc.text.includes('技术验收'),
      '虚构工作稿在原路径改写，原有案情与新增内容并存',
    )
    await click('.sa-editor-actions button', '文书')
    await input('.sa-editor-create input', '本机验收答复')
    await click('.sa-editor-create button', '新建空白文书')
    await find('.sa-editor-path', '本机验收答复.docx')
    await wait(() => !readyDraft.isConnected, '旧稿对应编辑器已经卸载')
    await pause(240)
    const doc = await find('.sa-editor [contenteditable="true"]')
    const draft = '请对照原件复核回款记录。'
    doc.focus()
    const edit = new InputEvent('beforeinput', {
      cancelable: true,
      bubbles: true,
      inputType: 'insertText',
      data: draft,
    })
    if (doc.dispatchEvent(edit)) document.execCommand('insertText', false, draft)
    await find('.sa-editor-meta', '未保存')
    await find('.sa-editor-workspace', draft)
    checked(
      all('.sa-opentab').some((t) => t.innerText.includes('●')),
      '编辑器输入后案件显示未保存',
    )
    await click('.sa-nav button', '案件总表')
    await pause(170)
    await bridge.invoke('qa_try_close')
    await find('.sa-editor-meta', '未保存')
    checked(all('.sa-editor-workspace')[0].innerText.includes(draft), '原生关窗保护带回未保存的稿件')
    await find('.sa-editor-meta', '已暂存到本机')
    const beforeLanguage = await api('file.read', { id: q.id, path: '本机验收答复.docx' })
    const beforeCanvas = (await find('.sa-editor-workspace')).querySelector('[contenteditable="true"]')
    await click('.sa-settings-link')
    await setUi('ja-JP')
    await click('.st-back')
    const translatedCanvas = await find('.sa-editor-workspace', draft)
    checked(
      translatedCanvas.innerText.includes(draft) &&
        !translatedCanvas.innerText.includes('已保存原件') &&
        (!beforeCanvas || beforeCanvas === translatedCanvas.querySelector('[contenteditable="true"]')),
      '切换日语保留工作稿与编辑器会话',
    )
    await click('.sa-settings-link')
    await setUi('zh-CN')
    await click('.st-back')
    const afterLanguage = await api('file.read', { id: q.id, path: '本机验收答复.docx' })
    checked(
      beforeLanguage.version === afterLanguage.version &&
        (await find('.sa-editor-workspace')).innerText.includes(draft),
      '界面换语言不写回 Word 原稿',
    )
    checked(all('.sa-editor-meta')[0].innerText.includes('未保存'), '临时稿不冒充已保存原件')
    await click('.sa-editor-actions button', '保存')
    await find('.sa-editor-meta', '已保存')
    const file = { id: q.id, path: '本机验收答复.docx' }
    const saved = await api('file.read', file)
    checked(saved.text.includes(draft), '案卷 DOCX 保存后能读出中文正文')
    await click('.sa-editor-actions button', '定稿前检查')
    await find('.sa-editor', '可定稿')
    await click('.sa-editor button', '保留定稿快照')
    const end = Date.now() + 15000
    let versions
    do {
      await pause(220)
      versions = (await api('doc.versions', file)).versions
    } while (!versions.some((v) => v.final) && Date.now() < end)
    checked(
      versions.some((v) => v.final && 'sha256:' + v.sha256 === saved.version) && versions.length >= 3,
      '同目录保留初稿与逐字节一致的定稿',
    )
    await click('.sa-editor-actions button', '送交复核')
    await find('.sr-text', draft)
    await find('.sa-review-dock button', '提交复核')
    await input('.sa-review-dock textarea', '核对回单与答复')
    await input('.sa-review-dock input[name=next]', '确认答复第二段')
    await click('.sa-review-dock button', '提交复核')
    await find('.sa-review-row', '本机验收答复.docx')
    const reviewed = (await api('matter.get', { id: q.id })).records.find(
      (r) => r.reference?.path === file.path,
    )
    checked(
      reviewed?.reference?.version === saved.version && reviewed?.review?.action === '提交',
      '文书送审绑定同一份原卷和版本',
    )
    await click('.sa-sectiontabs button', '文书写作')
    const resumed = await find('.sa-editor [contenteditable="true"]')
    resumed.focus()
    const more = '未提交的补充意见'
    const extra = new InputEvent('beforeinput', {
      cancelable: true,
      bubbles: true,
      inputType: 'insertText',
      data: more,
    })
    if (resumed.dispatchEvent(extra)) document.execCommand('insertText', false, more)
    await find('.sa-editor-meta', '已暂存到本机')
    checked((await api('draft.list', { id: q.id })).drafts.length === 1, '已暂存的修改在退出前单独保管')
    await click('.sn-trigger')
    await click('.sn-more .sn-manage')
    await click('.sn-options button', '最近更新')
    await wait(() => !all('.sa-recent').length, '重启前隐藏最近更新')
    report.doc = file
    report.width = window.innerWidth
    report.height = window.innerHeight
    checked(document.body.scrollWidth <= innerWidth, '主窗口无页面横向溢出')
    report.version = (await api('capabilities')).version
    report.ok = report.errors.length === 0
  } catch (e) {
    report.reason = String(e)
  }
  restoreDesk()
  if (oldDisplay === null) localStorage.removeItem(displayKey)
  else localStorage.setItem(displayKey, oldDisplay)
  await bridge.invoke('qa_completed', { report })
})()
