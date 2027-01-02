"""Offline appearance regression for the built PDF reader and DOCX editor."""

import base64
import json
from pathlib import Path
import runpy
import subprocess

from playwright.sync_api import expect, sync_playwright

# Reuse the same isolated host, resource allowlist and independent CSS probes.
settings = runpy.run_path(str(Path(__file__).with_name("settings-marker.py")))
FIXTURE = """(files)=>{
  const host=window.__TAURI_INTERNALS__,invoke=host.invoke
  const items=['pdf','docx'].map(ext=>({
    name:'Example.'+ext, path:'Example.'+ext, isDir:false, extension:ext,
    size:atob(files[ext]).length,modified:0,state:'ok',version:'sha256:'+ext,
    linkedVersion:null,favorite:false,tags:[],groups:[],note:'',revision:1
  }))
  host.invoke=async (cmd,args)=>{
    if(cmd!=='dispatch') return invoke(cmd,args)
    const {op,params}=args
    if(op==='settings.session.update') return {revision:params.revision+1}
    if(params?.id==='fixture'){
      if(op==='filing.list'||op==='review.draft.list')return []
      if(op==='library.scan')return {items,skipped:0,truncated:false,views:[]}
      if(op==='doc.list')return {files:[items[1]]}
      if(op==='doc.versions')return {versions:[]}
      if(op==='draft.list')return {drafts:[]}
      const entry=items.find(x=>x.path===params.path)
      if(op==='file.read'&&entry) return {
        ...entry, kind:entry.extension, base64:files[entry.extension],
        text:entry.extension==='docx'?'Sample document\\nSample passage for review.\\nThe second paragraph belongs to the same file.':null
      }
      if(entry===items[1]&&['doc.read','doc.stat','doc.inspect'].includes(op))
        return {...entry,sha256:'docx',fileId:'one',base64:files.docx,status:'ready',risks:[],scope:'Demo'}
    }
    return invoke(cmd,args)
  }
}"""


def documents(browser):
    page = browser.new_page(service_workers="block")
    page.route("**/*", lambda route: route.abort())
    page.set_content("""
        <style>@page {size: 480pt 630pt; margin: 50pt} body {font: 18px Arial}</style>
        <h1>Sample document</h1><p>First page</p>
        <h1 style="break-before: page">Second page</h1><p>Sample passage for review.</p>
    """)
    pdf = page.pdf(prefer_css_page_size=True)
    page.close()
    docx = subprocess.check_output(["node", "-e", """
        const {Document,Paragraph,TextRun,Packer} = require('docx')
        const doc = new Document({creator:'Example',sections:[{children:[
          new Paragraph({children:[new TextRun({text:'Sample document',bold:true,size:40,color:'803527'})]}),
          new Paragraph('Sample passage for review.'),
          new Paragraph('The second paragraph belongs to the same file.')
        ]}]})
        Packer.toBuffer(doc).then(bytes => process.stdout.write(bytes))
    """], cwd=Path(__file__).resolve().parents[1])
    return {ext: base64.b64encode(raw).decode() for ext, raw in [("pdf", pdf), ("docx", docx)]}


def check(browser, files, skin, language="zh-CN", width=1460):
    page = browser.new_page(viewport={"width": width, "height": 820}, service_workers="block")
    page.route("**/*", settings["serve"])
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    prefs = dict(look=skin, timing="still", language=language, populated=True)
    page.add_init_script(f"({settings['BRIDGE']})({json.dumps(prefs)});({FIXTURE})({json.dumps(files)})")
    page.goto(settings["ORIGIN"])
    find = page.locator
    token, matches = settings["token_checks"](page, skin)
    expect(find("html")).to_have_attribute("data-skin", skin)
    find(".sa-recent button").first.click()
    find(".sa-sectiontabs button").nth(1).click()
    find('.sr-file-open[title$=".pdf"]').click()
    expect(find(".sr-text-layer")).to_contain_text("First page")
    token(".sr-file-row.active strong", "color", "--dm-blue")
    token(".sr-inspector-toggle", "backgroundColor", "--dm-sub")
    token(".sr-controls", "backgroundColor", "--dm-sub")
    for bar in (".sr-controls", ".sr-list-options"):
        assert find(bar).evaluate("el => el.scrollWidth <= el.clientWidth"), (language, bar)
    controls = find(".sr-controls button")
    expect(controls.first).to_be_disabled()
    controls.nth(1).click()
    expect(controls.nth(1)).to_be_disabled()
    controls.nth(4).click()
    expect(controls.nth(3)).to_have_text("110%")
    controls.nth(3).click()
    title = find(".sr-text-layer").get_by_text("Second page")
    title.dblclick(position={"x": 18, "y": 14})
    expect(find(".sr-excerpt p")).to_have_text("Second")
    expect(find(".sr-pdf-page")).to_have_css("background-color", "rgb(255, 255, 255)")
    # Test the event boundary only. Do not open a system menu or invoke clipboard actions.
    page.evaluate("""() => {
      window.contexts = []
      document.addEventListener('contextmenu', event => contexts.push(event), true)
    }""")
    assert page.evaluate("String(getSelection())") == "Second"
    title.click(button="right", position={"x": 18, "y": 14})
    assert page.evaluate("String(getSelection())") == "Second"
    expect(find(".sr-excerpt p")).to_have_text("Second")
    if skin == "seal":
        find(".dm-trigger").click()
        find(".dm-picks [data-tone=jade]").click()
        expect(find("html")).to_have_attribute("data-skin", "jade")
        token(".sr-controls", "backgroundColor", "--dm-sub")
        find(".dm-done .sa-btn:not(.primary, .dm-default)").click()
        expect(find("html")).to_have_attribute("data-skin", skin)
        expect(find(".sr-excerpt p")).to_have_text("Second")
    find(".sr-filter-more").click()
    find(".sr-prompt select").first.click()
    matches(".sa-modal .dm-menu")
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    find(".sr-list-actions button").first.click()
    token(".sr-prompt-detail", "backgroundColor", "--dm-sub")
    expect(find(".sr-prompt input")).to_be_focused()
    page.keyboard.press("Escape")
    find('.sr-file-open[title$=".docx"]').click()
    expect(find(".sr-text")).to_contain_text("Sample passage")
    find(".sr-toolbar button").click()

    title = find(".docx-line").first
    point = {"x": 28, "y": 17}
    title.dblclick(position=point)
    title.click(button="right", position=point)
    assert page.evaluate("contexts.map(e => e.defaultPrevented)") == [False, False]
    expect(find(".docx-contextmenu")).to_have_count(0)
    assert page.evaluate("String(getSelection())") == "Sample"
    matches(".docx-toolbar", "--dm-sub")
    token('.docx-toolbar [data-slot="text.bold"][data-active]', "backgroundColor", "--dm-blue")
    if width >= 1400:
        for trigger, popup in [
            ("style-trigger", "style-content"), ("font-family-trigger", "font-family-content"),
            ("alignment-trigger", "alignment-popup"), ("colorsplit-caret", "swatch-popup"),
        ]:
            find(".docx-toolbar__" + trigger).first.click()
            matches(".docx-toolbar__" + popup)
            if popup == "swatch-popup":
                assert find(".docx-toolbar__swatch").evaluate_all("""nodes => nodes.length > 10 &&
                  nodes.every(el => getComputedStyle(el).backgroundColor === el.style.backgroundColor)""")
            page.keyboard.press("Escape")
    spacing = find(".docx-toolbar__line-spacing-trigger:visible")
    if not spacing.count():
        find(".docx-toolbar__more-trigger").click()
        matches(".docx-toolbar__more-panel")
    spacing.first.click()
    matches(".docx-toolbar__line-spacing-menu")
    token(".docx-toolbar__line-spacing-menu [aria-checked=true]", "backgroundColor", "--dm-tint")
    find('[data-slot="paragraph.dialog"]').click()
    matches(".docx-dialog")
    token(".docx-dialog", "backgroundColor", "--dm-backdrop", "::backdrop")
    token(".docx-dialog__input", "borderTopLeftRadius", "--dm-radius")
    token(".docx-dialog__input:focus-visible", "outlineColor", "--dm-focus")
    page.keyboard.press("Escape")
    expect(find(".docx-dialog")).to_have_count(0)
    expect(find(".docx-pages")).to_be_focused()
    assert page.evaluate("String(getSelection())") == "Sample"
    expect(find(".docx-page").first).to_have_css("background-color", "rgb(255, 255, 255)")
    expect(title.locator(".layout-run-text").first).to_have_css("color", "rgb(128, 53, 39)")
    expect(find(".sa-editor-actions button").nth(1)).to_be_disabled()
    if skin == "seal":
        # The engine owns the selected range while focus moves into the appearance picker.
        find(".dm-trigger").click()
        find(".dm-picks [data-tone=jade]").click()
        find(".dm-done .primary").click()
        expect(find("html")).to_have_attribute("data-skin", "jade")
        matches(".docx-toolbar", "--dm-sub")
        expect(title.locator(".layout-run-text").first).to_have_css("color", "rgb(128, 53, 39)")
        find(".sa-editor-actions button").nth(4).click()
        expect(find(".sa-dock-source blockquote")).to_have_text("Sample")
    else:
        if skin == "matrix":
            bold = find('.docx-toolbar [data-slot="text.bold"][data-active]')
            for scheme in ("light", "dark"):
                page.emulate_media(forced_colors="active", color_scheme=scheme)
                page.keyboard.press("Shift")
                bold.focus()
                expect(bold).to_be_focused()
                expect(bold).to_have_css("border-top-width", "2px")
                expect(bold).to_have_css("outline-style", "solid")
            page.emulate_media(forced_colors="none")
        find(".sa-editor-actions button").nth(3).click()
        token(".sa-editor-panel-head", "backgroundColor", "--dm-side")
    assert not errors and not page.evaluate("unexpected"), (errors, page.evaluate("unexpected"))
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        with playwright.chromium.launch(headless=True) as browser:
            files = documents(browser)
            for look in ("seal", "matrix", "ascii", "jade", "amber", "nebula"):
                check(browser, files, look)
            for language in ("en-US", "ja-JP"):
                check(browser, files, "nebula", language, 940)
            print("Reader and editor appearance checks OK", browser.version)
