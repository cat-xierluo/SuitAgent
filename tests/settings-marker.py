"""Optional offline UI check. Run after npm run build with Python Playwright and Chromium."""

from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "desktop" / "dist"
ORIGIN = "https://settings.invalid"
BRIDGE = """
({look, timing, language}) => {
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


def check(browser, look, timing, language, reduced=False, forced=False, narrow=False):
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
    page.add_init_script(f"({BRIDGE})({{look:'{look}', timing:'{timing}', language:'{language}'}})")
    page.goto(ORIGIN)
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


if __name__ == "__main__":
    with sync_playwright() as playwright:
        with playwright.chromium.launch(headless=True) as browser:
            check(browser, "matrix", "brief", "zh-CN", forced=True, narrow=True)
            for skin in ("matrix", "ascii", "jade", "seal", "amber", "nebula"):
                for lang in ("zh-CN", "en-US", "ja-JP"):
                    check(browser, skin, "brief", lang, narrow=lang != "zh-CN")
            check(browser, "amber", "still", "en-US")
            check(browser, "jade", "loop", "ja-JP")
            check(browser, "nebula", "loop", "zh-CN", reduced=True)
            print("Settings marker OK", browser.version)
