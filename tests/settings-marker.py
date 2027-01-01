"""Optional offline UI check. Run after npm run build with Python Playwright and Chromium."""

from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "desktop" / "dist"
ORIGIN = "https://settings.invalid"
BRIDGE = """
({look, timing, language, populated}) => {
  if (!localStorage.getItem('suitagent.appearance.v1'))
    localStorage.setItem('suitagent.appearance.v1', JSON.stringify({look, timing, pointer:'off'}))
  localStorage.setItem('suitagent.language.v1', language)
  const replies = {
    launch_mode: true, editor_dirty: null, cli_location: {platform:'other'},
    'app.snapshot': {demo:true, matters:[], events:[], version:'0.0.0', workspace:'demo',
      channelPending:0, sidebar:{revision:0, hidden:[], available:[], showRecent:true}},
    'settings.session.get': {tabs:[], revision:0, active:null},
    'settings.portfolio.get': {views:[], revision:0, defaultId:null},
    'agent.roles': {roles:[{roleId:'writer', name:'Demo', instruction:'', revision:1}]},
    'connection.list': {profiles:[], presets:[], secureSupported:false},
    'connection.routes': {revision:0, routes:[]}, 'connection.discover': {items:[]},
    'channel.list': {messages:[], bindings:[]}, 'connector.get': {profiles:[], revision:0, profile:''},
    'extensions.list': {items:[], origin:'bundled', serial:1, commit:'demo', source:'demo'}
  }
  if (populated) {
    const today = new Date().toLocaleDateString('sv-SE')
    replies['app.snapshot'].matters.push({
      id:'fixture', name:'Demo', kind:'非诉', client:'', status:'active', revision:1,
      accepted:true, writable:true, path:'demo', updatedAt:today, records:[],
      engagement:{contract:'', payment:'', firm:''},
      branches:[{id:'one', name:'Sample', stage:'', blocker:'', next:'Review', owner:'本人',
        reviewAt:'', due:today, done:false}]
    })
    replies['project.list'] = []
    replies['agent.list'] = {roles:[], tasks:[]}
    replies['library.scan'] = {skipped:0, truncated:false, items:[{
      name:'Example.pdf', path:'Example.pdf', isDir:false, extension:'pdf', size:100, modified:0,
      state:'ok', version:null, favorite:false, tags:[], groups:[], note:'', revision:1
    }]}
    replies['connector.get'] = {revision:1, profile:'native', profiles:[
      {id:'native', title:'Demo A', service:'a', tools:[]},
      {id:'second', title:'Demo B', service:'b', tools:[]}
    ]}
    replies['extensions.list'].items.push({
      id:'demo', name:'Demo', kind:'skill', example:false, summary:'Demo', version:'1.0',
      versions:['1.0'], permissions:[], changes:'', maintainer:'Demo', license:'Demo',
      installed:null, previous:null, reason:null, enabled:false, canUpdate:false, installable:false
    })
  }
  window.unexpected = []
  window.__TAURI_INTERNALS__ = {invoke: async (cmd, args) => {
    const op = cmd === 'dispatch' ? args.op : cmd
    // The empty demo workspace can persist its empty list of open cases on startup.
    if (op === 'settings.session.update' && args.params.tabs.length === 0) return {revision:1}
    if (Object.hasOwn(replies, op)) return structuredClone(replies[op])
    window.unexpected.push(op)
    throw Error('Unsupported fixture call')
  }}
}
"""


def serve(route):
    path = DIST / (urlsplit(route.request.url).path.lstrip("/") or "index.html")
    if route.request.url.startswith(ORIGIN + "/") and path.resolve().is_relative_to(DIST) and path.is_file():
        route.fulfill(path=path)
    else:
        route.abort()


def open_page(browser, look, timing, language, reduced=False, forced=False, narrow=False, populated=False):
    page = browser.new_page(
        viewport={"width": 900, "height": 520} if narrow else {"width": 1000, "height": 675},
        service_workers="block",
        reduced_motion="reduce" if reduced else "no-preference",
        forced_colors="active" if forced else "none",
    )
    errors = []
    page.on("pageerror", lambda error: errors.append(error))
    page.set_default_timeout(5000)
    page.route("**/*", serve)
    page.add_init_script(
        f"({BRIDGE})({{look:'{look}', timing:'{timing}', language:'{language}', populated:{str(populated).lower()}}})"
    )
    page.goto(ORIGIN)
    return page, errors


def check(browser, look, timing, language, reduced=False, forced=False, narrow=False):
    page, errors = open_page(browser, look, timing, language, reduced, forced, narrow)
    page.locator(".sa-settings-link").click()
    tabs = page.locator(".st-tabs[aria-orientation=vertical]")
    selected = tabs.locator('[aria-selected="true"]')
    expect(selected).to_have_count(1)
    expect(selected).to_be_focused()
    expect(page.locator("html")).to_have_attribute("data-skin", look)
    expect(page.locator("[data-testid=language]")).to_have_value(language)
    tabs.evaluate("""el => {
      window.transitions = []
      el.addEventListener('transitionrun', e => {
        if (e.pseudoElement === '::after') window.transitions.push(e.propertyName)
      })
    }""")
    page.keyboard.press("End")
    about = page.locator("#st-tab-about")
    expect(about).to_be_focused()
    expect(about).to_be_in_viewport(ratio=1)
    if narrow:
        assert tabs.evaluate("el => el.scrollTop > 0")
    page.keyboard.press("Tab")
    expect(page.locator("#st-panel-about")).to_be_focused()
    if forced:
        assert about.evaluate("""el => {
          const mark = getComputedStyle(el, '::after')
          return parseFloat(mark.borderInlineStartWidth) > 0 &&
            mark.borderInlineStartColor !== getComputedStyle(el).backgroundColor
        }"""), "Selection needs a visible edge when focus moves away"

    page.keyboard.press("Shift+Tab")
    for key, section in [
        ("Home", "workspace"), ("ArrowUp", "about"), ("ArrowDown", "workspace"),
        ("ArrowRight", "sidebar"), ("ArrowLeft", "workspace"),
    ]:
        page.keyboard.press(key)
        expect(selected).to_have_id("st-tab-" + section)
        expect(selected).to_be_focused()
        expect(tabs.locator('[tabindex="0"]')).to_have_count(1)
        expect(page.locator(".st-panel:visible")).to_have_id(selected.get_attribute("aria-controls"))
    assert selected.evaluate("el => parseFloat(getComputedStyle(el).outlineWidth) > 0")
    page.locator("#st-tab-roles").click()
    draft = page.locator("#st-panel-roles textarea")
    draft.fill("Draft")
    page.locator("#st-tab-workspace").click()
    page.locator("#st-tab-roles").click()
    expect(draft).to_have_value("Draft")
    moving = timing != "still" and not reduced and not forced
    # Switch before the previous transition finishes, without a round trip per frame.
    interrupted = tabs.evaluate("""async list => {
      const tabs = [...list.querySelectorAll('[role=tab]')]
      const frame = () => new Promise(requestAnimationFrame)
      const check = target => {
        const panels = document.querySelectorAll('.st-panel:not([hidden])')
        if (panels.length !== 1 || panels[0].id !== target.getAttribute('aria-controls'))
          throw Error('Panel does not match the last selection')
        for (const tab of tabs) {
          const mark = getComputedStyle(tab, '::after')
          if ((tab === target) !== (tab.getAttribute('aria-selected') === 'true') ||
              (tab === target) !== (mark.visibility === 'visible') ||
              mark.pointerEvents !== 'none' || mark.opacity !== '1')
            throw Error('Unexpected marker on ' + tab.id)
        }
      }
      let interrupted = false
      await frame()
      for (const target of [tabs.at(-1), tabs[0], tabs[1], tabs[0]]) {
        const current = list.querySelector('[aria-selected=true]')
        interrupted ||= getComputedStyle(current, '::after').transform !== 'none'
        target.click()
        await frame()
        check(target)
      }
      const end = performance.now() + 200
      do {
        await frame()
        check(tabs[0])
      } while (performance.now() < end)
      return interrupted
    }""")
    if moving:
        assert interrupted, "No in-progress marker observed during rapid switching"
    else:
        assert selected.evaluate("""el => {
          const mark = getComputedStyle(el, '::after')
          return mark.transitionDuration === '0s' && mark.animationName === 'none' && mark.transform === 'none'
        }""")
    assert set(page.evaluate("transitions")) == ({"transform"} if moving else set())
    assert not errors and not page.evaluate("unexpected"), (errors, page.evaluate("unexpected"))
    page.close()


def token_checks(page, look):
    find = page.locator

    def check_token(selector, prop, token, pseudo=None):
        # Resolve color-mix and calc independently of component rules.
        node = find(selector).first
        expect(node).to_be_visible()
        actual, expected = node.evaluate("""(el, [prop, token, pseudo]) => {
          const probe = document.createElement('i')
          probe.style[prop] = 'var(' + token + ')'
          document.body.append(probe)
          const result = [getComputedStyle(el, pseudo)[prop], getComputedStyle(probe)[prop]]
          probe.remove()
          return result
        }""", [prop, token, pseudo])
        assert actual == expected and actual not in ("none", "0px", "rgba(0, 0, 0, 0)"), (
            look, selector, prop, actual, expected,
        )
        return actual

    def matches(selector, background="--paper", radius="--dm-panel-radius"):
        check_token(selector, "borderTopLeftRadius", radius)
        return check_token(selector, "backgroundColor", background)

    return check_token, matches


def check_skin(browser, look):
    previous = "jade" if look == "matrix" else "matrix"
    page, errors = open_page(browser, previous, "still", "zh-CN", populated=True)
    find = page.locator

    def choose():
        find(".dm-trigger").click()
        find(f".dm-picks [data-tone={look}]").click()
        expect(find("html")).to_have_attribute("data-skin", look)

    check_token, matches = token_checks(page, look)
    find(".sa-settings-link").click()
    find("#st-tab-roles").click()
    draft = find(".role-settings textarea")
    draft.fill("Draft")
    choose()
    preview = matches(".role-settings textarea", radius="--dm-radius")
    matches(".sa-modal")
    check_token(".sa-modal", "backgroundColor", "--dm-backdrop", "::backdrop")
    find(".dm-done .sa-btn:not(.primary, .dm-default)").click()
    expect(find("html")).to_have_attribute("data-skin", previous)
    assert matches(".role-settings textarea", radius="--dm-radius") != preview
    expect(draft).to_have_value("Draft")
    choose()
    find(".dm-done .primary").click()
    expect(draft).to_have_value("Draft")
    assert matches(".role-settings textarea", radius="--dm-radius") == preview
    # Discard the synthetic draft before reloading to check local appearance persistence.
    draft.fill("")
    # The next document gets a new bridge. Check this one's calls before navigating.
    assert not errors and not page.evaluate("unexpected"), (errors, page.evaluate("unexpected"))
    page.reload()
    expect(find("html")).to_have_attribute("data-skin", look)

    for module, selector in [
        ("home", ".ah-ideas button"), ("today", ".sa-sector"), ("cases", ".pf-table-wrap"),
        ("projects", ".pr-sample"), ("files", ".ct-search"), ("calendar", ".sa-cal-week"),
        ("agents", ".ag-compose"),
    ]:
        find(f"[data-page={module}] .sn-open").click()
        matches(selector, radius="--dm-radius" if module in ("home", "files") else "--dm-panel-radius")
        if module == "today":
            find(".sa-week button:not(.today)").first.click()
            find(".sa-week button.today").click()
            selected = find(".sa-week button.selected.dot")
            expect(selected).to_have_attribute("aria-pressed", "true")
            assert selected.evaluate(r"""el => {
              const bg = getComputedStyle(el).backgroundColor
              const fg = getComputedStyle(el.querySelector('strong')).color
              const luminance = rgb => rgb.match(/\d+/g).reduce((sum, c, i) => {
                const n = Number(c) / 255
                return sum + [0.2126, 0.7152, 0.0722][i] *
                  (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
              }, 0)
              return fg === getComputedStyle(el).color &&
                fg === getComputedStyle(el, '::after').backgroundColor &&
                (luminance(fg) + 0.05) / (luminance(bg) + 0.05) >= 4.5
            }"""), look
        if module == "cases":
            find(".pf-filter-button").click()
            matches(".pf-filters")
        if module == "files":
            expect(find(".ct-icon.ct-PDF")).to_be_visible()
        if module == "calendar":
            find(".sa-cal-switch button").last.click()
            matches(".sa-cal-agenda")
            find(".sa-cal-header .sa-cal-primary").click()
            matches(".sa-cal-dialog")
            check_token(".sa-cal-overlay", "backgroundColor", "--dm-backdrop")
            page.keyboard.press("Escape")
            expect(find(".sa-cal-dialog")).to_have_count(0)

    find(".sa-settings-link").click()
    for section, selector in [
        ("workspace", ".st-grants"), ("sidebar", ".sn-options"), ("models", ".cn-empty"),
        ("channels", ".ch-section"), ("office", ".oa-settings section"),
        ("extensions", ".ext-detail"), ("cli", ".cli-guide-browser"),
    ]:
        find("#st-tab-" + section).click()
        matches(selector)
        if section == "models":
            find(".cn-route button").first.click()
            matches(".cn-route-editor", "--dm-tint", "--dm-radius")
            find(".cn-route-editor .cn-actions button").first.click()
            find(".cn-header .cn-primary").click()
            matches("dialog.cn-dialog")
            expect(find(".cn-dialog-head")).not_to_have_css("background-image", "none")
            name = find(".cn-form input").first
            name.focus()
            check_token(".cn-form input", "boxShadow", "--dm-focus-ring")
            check_token(".cn-dialog", "backgroundColor", "--dm-backdrop", "::backdrop")
            protocol = find(".cn-form select").nth(1)
            value = protocol.input_value()
            page.keyboard.press("Tab")
            page.keyboard.press("Tab")
            expect(protocol).to_be_focused()
            page.keyboard.press("Enter")
            matches("dialog.cn-dialog .dm-menu")
            page.keyboard.press("ArrowDown")
            matches(".dm-menu [data-current=true][aria-selected=false]", "--dm-tint", "--dm-radius")
            page.keyboard.press("Escape")
            expect(protocol).to_be_focused()
            expect(protocol).to_have_value(value)
            page.keyboard.press("Escape")
            expect(find(".cn-dialog")).to_have_count(0)
        if section == "office":
            matches(".oa-command", "--dm-sub", "--dm-radius")
            find(".oa-options button").last.click()
            matches(".oa-options button[aria-pressed=true]", "--dm-tint", "--dm-radius")
            matches(".oa-binding", "--dm-sub", "--dm-radius")
        if section == "extensions":
            find(".ext-row").first.click()
            expect(find(".ext-detail h3")).to_have_text("Demo")
            check_token(".ext-row.selected", "backgroundColor", "--dm-tint")
        if section == "cli":
            find(".cli-guide-list button").nth(1).click()
            expect(find(".cli-guide-list button").nth(1)).to_have_attribute("aria-pressed", "true")
    find("#st-tab-about").click()
    find(".st-licenses summary").first.click()
    matches(".st-licenses pre", "--dm-sub", "--dm-radius")
    assert not errors and not page.evaluate("unexpected"), (errors, page.evaluate("unexpected"))
    page.close()
    return preview


if __name__ == "__main__":
    with sync_playwright() as playwright:
        with playwright.chromium.launch(headless=True) as browser:
            check(browser, "matrix", "brief", "zh-CN", forced=True, narrow=True)
            surfaces = set()
            for skin in ("matrix", "ascii", "jade", "seal", "amber", "nebula"):
                surfaces.add(check_skin(browser, skin))
                for lang in ("zh-CN", "en-US", "ja-JP"):
                    check(browser, skin, "brief", lang, narrow=lang != "zh-CN")
            assert len(surfaces) == 6
            check(browser, "amber", "still", "en-US")
            check(browser, "jade", "loop", "ja-JP")
            check(browser, "nebula", "loop", "zh-CN", reduced=True)
            print("Settings marker and skin checks OK", browser.version)
