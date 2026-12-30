#!/usr/bin/env python3
"""GitHub 版（index.html）：沒有 window.claude，用 IndexedDB，答覆靠複製提問、貼上答覆。"""
import re
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import ROOT, NOTE, ANSWER, check, finish, footer_version, serve, png_file, browser, sync_playwright  # noqa: E402


def main():
    html = (ROOT / 'index.html').read_text(encoding='utf-8')
    dist = ROOT / 'dist' / 'reading-log.html'
    ver = footer_version(html)
    check(bool(ver), '頁底有版本號')
    check(dist.exists() and footer_version(dist.read_text(encoding='utf-8')) == ver, '兩個版本版本號相同')
    check('@@' not in html, '沒有未代入的佔位符')
    method = (ROOT / 'METHOD.md').read_text(encoding='utf-8')
    check(ver in method, 'METHOD.md 版本號與頁面相同')

    srv, url = serve(ROOT)
    img = png_file()
    with sync_playwright() as pw:
        b = browser(pw)
        ctx = b.new_context(permissions=['clipboard-read', 'clipboard-write'])
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(url + 'index.html')
        page.wait_for_selector('#notice:not([hidden])')

        check(page.is_hidden('#askBtn') and page.is_visible('#copyBtn'), '沒有 Claude：顯示「複製提問文字並儲存」')
        check('GitHub 版' in page.inner_text('#whereAmI'), '頁底說明正在用 GitHub 版')
        check(page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--line').trim()") == 'rgba(255,255,255,.0001)', '邊框 --line 維持定案值')

        # 內文頁：重述不足 20 字不可送出
        page.set_input_files('#file', img)
        page.fill('#note', '太短')
        check(page.is_disabled('#copyBtn') and '重述還差' in page.inner_text('#gateMsg'), '內文頁重述不足 20 字被擋')
        check(page.evaluate("document.querySelectorAll('#records article').length") == 0, '被擋時沒有儲存')

        # 足 20 字：複製並儲存
        page.fill('#note', NOTE)
        page.click('#copyBtn')
        page.wait_for_function("document.getElementById('say').textContent.includes('儲存')")
        clip = page.evaluate('navigator.clipboard.readText()')
        check(NOTE in clip and '【核對】' in clip, '提問文字已複製，含重述和【核對】')
        page.wait_for_selector('#records article')

        # 貼上答覆
        page.click('#records article button:has-text("貼上答覆")')
        page.fill('#records article textarea', ANSWER)
        page.click('#records article button:has-text("儲存答覆")')
        page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
        rec = page.inner_text('#records')
        check('第一章' in rec, '答覆解析出書名和章節')

        # 封面／目錄：不需重述
        page.check('#modeB')
        check(page.is_hidden('#noteWrap'), '篩書模式隱藏重述欄')
        page.set_input_files('#file', img)
        page.click('#copyBtn')
        page.wait_for_function("document.querySelectorAll('#records article').length >= 2 || document.getElementById('records').textContent.includes('2')")
        clip = page.evaluate('navigator.clipboard.readText()')
        check('【核心主張】' in clip, '篩書提問用【核心主張】')


        # 全書整理（複製模式）：複製提問、貼上答覆
        page.click('#dgBooks button:has-text("測試之書")')
        page.click('.dg-chip:nth-child(10)')
        page.click('.dg-slide[data-kind=iceberg] button:has-text("生成")')
        page.wait_for_selector('.dg-panel textarea[aria-label="整理答覆"]')
        clip = page.evaluate('navigator.clipboard.readText()')
        check('冰山圖' in clip and NOTE in clip, '整理提問已複製，含版式和重述')
        page.fill('.dg-panel textarea[aria-label="整理答覆"]', '題：測試\n上：表面一\n下：深層一｜對應表面一')
        page.click('.dg-panel button:has-text("儲存答覆")')
        page.wait_for_selector('svg.dg-iceberg')
        check('深層一' in page.text_content('svg.dg-iceberg'), '冰山圖：貼上答覆後畫成圖，含水面下')
        with page.expect_download() as dl:
            page.click('.dg-slide[data-kind=iceberg] button:has-text("下載圖片")')
        check(Path(dl.value.path()).read_bytes()[:4] == b'\x89PNG', '冰山圖可下載為 PNG')

        # 重新載入：IndexedDB 保留
        page.reload()
        page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
        check(True, '重新載入後記錄仍在')

        keys = page.evaluate('Object.keys(localStorage)')
        check(all(k.startswith('reading-log:') for k in keys), 'localStorage 鍵全部有 reading-log: 前綴')

        # 匯出備份
        with page.expect_download() as dl:
            page.click('#expJson')
        data = json.loads(Path(dl.value.path()).read_text(encoding='utf-8'))
        check(data.get('app') == '睇書記錄' and len(data['entries']) == 2, '匯出 JSON：app 名稱和記錄數')
        check(len(data.get('images', {})) == 2, '匯出 JSON 包括相片')
        e0 = next(e for e in data['entries'] if e.get('mode') == 'A')
        check(e0.get('cover') == {'hit': 2, 'total': 3} and e0.get('wrong') == 1, '覆蓋 2/3、講錯 1 已儲存')

        # 匯入到全新瀏覽器
        bk = Path(dl.value.path())
        ctx2 = b.new_context()
        p2 = ctx2.new_page()
        p2.goto(url + 'index.html')
        p2.wait_for_selector('#notice:not([hidden])')
        p2.set_input_files('#impFile', str(bk))
        p2.wait_for_function("document.getElementById('bkSay').textContent.includes('已匯入')")
        check('記錄 2 條' in p2.inner_text('#bkSay'), '匯入到另一個瀏覽器：2 條記錄')

        # 匯入舊格式（沒有 mode、cover）
        old = {'app': '睇書記錄', 'entries': [{'id': 'old1', 'note': '舊記錄', 'answer': '【核對】舊', 'createdAt': 1}]}
        op = Path(png_file()).with_name('old.json')
        op.write_text(json.dumps(old, ensure_ascii=False), encoding='utf-8')
        p2.set_input_files('#impFile', str(op))
        p2.wait_for_function("document.getElementById('bkSay').textContent.includes('記錄 1 條')")
        check(True, '沒有 mode、cover 的舊記錄可匯入')

        check(not errors, '沒有 JavaScript 錯誤' + (('：' + errors[0]) if errors else ''))
        web_mode(b, url, img)
        b.close()
    srv.shutdown()
    api_check()
    finish()


RECS = '書名：新書甲（New Book A）\n作者／出版年月／出版社：某作者／2026 年 10 月／某出版社\n類型：論點書'


STATE = {}


DG_BODY = '題：測試\n節：甲｜說明\n點：一\n連：甲 → 乙｜導致\n句：一句｜第一章\n做：行動｜標準\n上：表面\n下：深層｜表面'


def web_mode(b, url, img):
    """Vercel 網頁版：/api/ask 存在時，單一引擎 Gemini 4 Hydrogen（無自動降級），支援純文字篩書與循序三批視覺筆記。"""
    import time
    calls = []
    dg_events = []

    def handle(route):
        r = route.request
        if r.method == 'GET':
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({
                'app': '睇書記錄', 'configured': True, 'maxImages': 4,
                'providers': ['gemini'], 'model': 'gemini-4-hydrogen',
                'modelName': 'Gemini 4 Hydrogen', 'region': 'iad1',
                'maxDuration': 120, 'serverTimeoutMs': 90000, 'fetchTimeoutMs': 125000,
                'digestBatchSize': 4, 'digestGapMs': 80
            }))
        body = json.loads(r.post_data)
        calls.append(body)
        if body.get('pass') != 'secret':
            return route.fulfill(status=401, content_type='application/json', body='{"error":"bad_pass"}')
        if STATE.get('err') == 'rate_limited':
            return route.fulfill(status=200, content_type='application/x-ndjson', body=json.dumps({
                'error': 'rate_limited', 'detail': 'gemini-4-hydrogen 429 quota',
                'model': 'gemini-4-hydrogen', 'status': 429, 'elapsedMs': 320
            }, ensure_ascii=False) + '\n')
        if STATE.get('err') == 'region_blocked':
            return route.fulfill(status=200, content_type='application/x-ndjson', body=json.dumps({
                'error': 'region_blocked', 'detail': 'gemini-4-hydrogen 400 location not supported',
                'model': 'gemini-4-hydrogen', 'status': 400, 'elapsedMs': 180
            }, ensure_ascii=False) + '\n')
        if STATE.get('err') == 'server_timeout':
            return route.fulfill(status=200, content_type='application/x-ndjson', body=json.dumps({
                'error': 'server_timeout', 'detail': '後端等待回應逾時（超過 90 秒）',
                'model': 'gemini-4-hydrogen', 'status': 504, 'elapsedMs': 90100
            }, ensure_ascii=False) + '\n')
        if STATE.get('err') == 'raw_504':
            return route.fulfill(status=504, content_type='text/plain', body='FUNCTION_INVOCATION_TIMEOUT')
        if 'EMPTY' in body.get('prompt', '') or STATE.get('empty'):
            return route.fulfill(status=200, content_type='application/x-ndjson', body='{"status":"thinking","model":"gemini-4-hydrogen"}\n{"done":true,"truncated":false,"provider":"gemini","model":"gemini-4-hydrogen-20261112"}\n')
        if '你是選書顧問' in body.get('prompt', ''):
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': 'gemini-4-hydrogen-20261112', 'sources': [{'title': '出版社新書頁', 'uri': 'https://example.com/new-book'}, {'title': '壞連結', 'uri': 'javascript:alert(1)'}]}
            lines = [json.dumps({'status': 'thinking', 'model': 'gemini-4-hydrogen'}), json.dumps({'t': RECS}, ensure_ascii=False), json.dumps(done, ensure_ascii=False)]
            return route.fulfill(status=200, content_type='application/x-ndjson', body='\n'.join(lines) + '\n')
        kinds = re.findall(r'^===版式：/([a-z]+)===', body.get('prompt', ''), re.M)
        if kinds:
            STATE['dg'] = STATE.get('dg', 0) + 1
            dg_events.append((time.monotonic(), list(kinds)))
            if STATE['dg'] == 1:
                kinds = [k for k in dg_events[-1][1] if k != 'themes']   # 第 1 批故意漏 1 種，測試循序補齊
            text = ''.join('===版式：/' + k + '===\n' + DG_BODY + '\n' for k in kinds)
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': 'gemini-4-hydrogen-20261112'}
            lines = [json.dumps({'status': 'thinking', 'model': 'gemini-4-hydrogen'}), json.dumps({'t': text}, ensure_ascii=False), json.dumps(done, ensure_ascii=False)]
            return route.fulfill(status=200, content_type='application/x-ndjson', body='\n'.join(lines) + '\n')
        if body.get('query') == '純文字測試書':
            text_ans = '書名：《純文字測試書》\n章節：封面\n類型：論點書\n\n【核心主張】\n主張一。\n【背景與批評】批評。\n【第一性原理】推理。\n【解構】假設。\n【下一步】行動。'
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': 'gemini-4-hydrogen-20261112', 'retrieval': 'L0+L1(ddg+jina)', 'skipped': [], 'sources': [{'title': '書評乙', 'uri': 'https://example.com/review-b'}]}
            lines = [json.dumps({'status': 'thinking', 'model': 'gemini-4-hydrogen'}), json.dumps({'t': text_ans}, ensure_ascii=False), json.dumps(done, ensure_ascii=False)]
            return route.fulfill(status=200, content_type='application/x-ndjson', body='\n'.join(lines) + '\n')
        lines = [
            json.dumps({'status': 'thinking', 'model': 'gemini-4-hydrogen'}),
            json.dumps({'t': ANSWER[:30]}, ensure_ascii=False),
            json.dumps({'t': ANSWER[30:]}, ensure_ascii=False),
            json.dumps({'done': True, 'truncated': False, 'provider': 'gemini', 'model': 'gemini-4-hydrogen-20261112', 'retrieval': 'user_text', 'skipped': [], 'sources': [{'title': '書評甲', 'uri': 'https://example.com/review'}, {'title': '壞', 'uri': 'javascript:x'}]}, ensure_ascii=False)
        ]
        return route.fulfill(status=200, content_type='application/x-ndjson', body='\n'.join(lines) + '\n')

    ctx = b.new_context()
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/api/ask', handle)
    page.goto(url + 'index.html')
    page.wait_for_function("document.getElementById('whereAmI').textContent.includes('網頁版')")
    check(page.is_visible('#recsCard') and not any('你是選書顧問' in c['prompt'] for c in calls), '網頁版顯示新書推介；未有通行碼不會自動搜尋')
    where = page.inner_text('#whereAmI')
    check('Gemini 4 Hydrogen' in where and '單一引擎不自動降級' in where, '頁底顯示單一引擎 Gemini 4 Hydrogen（無自動降級）')
    check(page.is_visible('#askBtn') and page.is_hidden('#copyBtn') and page.is_visible('#pass'), '網頁版：顯示「核對我的重述」和通行碼欄')

    page.set_input_files('#file', img)
    page.fill('#note', NOTE)
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('通行碼')")
    check(not calls, '未輸入通行碼不會送出')

    page.fill('#pass', 'wrong')
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('通行碼不正確')")
    check(page.evaluate("document.querySelectorAll('#records article').length") == 0, '通行碼錯誤時沒有儲存')

    page.fill('#pass', 'secret')
    STATE['err'] = 'rate_limited'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('Gemini 4 Hydrogen 目前達到速率或每日免費上限')")
    say429 = page.inner_text('#say')
    check('未自動切換其他模型' in say429 and '類型：Google 限流 429' in say429 and '模型：gemini-4-hydrogen' in say429 and 'HTTP：429' in say429 and '耗時：' in say429, '429 限流時顯示白話提示、類型、模型、HTTP 與耗時')

    STATE['err'] = 'region_blocked'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('iad1')")
    say_reg = page.inner_text('#say')
    check('hkg1' in say_reg and '未自動切換其他模型' in say_reg and '類型：地區封鎖' in say_reg and '模型：gemini-4-hydrogen' in say_reg and 'HTTP：400' in say_reg and '耗時：' in say_reg, '區域限制錯誤明確提示美國 iad1（非 hkg1）與完整診斷欄位')

    STATE['err'] = 'server_timeout'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('類型：後端逾時')")
    say_st = page.inner_text('#say')
    check('模型：gemini-4-hydrogen' in say_st and 'HTTP：504' in say_st and '耗時：90.1 秒' in say_st, 'NDJSON 後端逾時顯示類型、模型、HTTP 504 與耗時')

    STATE['err'] = 'raw_504'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('HTTP：504') && document.getElementById('say').textContent.includes('詳情：HTTP 504')")
    say_r504 = page.inner_text('#say')
    check('類型：後端逾時' in say_r504 and '模型：gemini-4-hydrogen' in say_r504 and '耗時：' in say_r504, '純文字 HTTP 504 平台逾時也分類為後端逾時並顯示診斷欄位')
    STATE['err'] = None

    STATE['empty'] = True
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('沒有回覆')")
    check(page.evaluate("document.querySelectorAll('#records article').length") == 0, '空答覆不會儲存，並顯示原因')
    STATE['empty'] = False

    page.click('#askBtn')
    page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
    last = calls[-1]
    check(NOTE in last['prompt'] and '【核對】' in last['prompt'] and len(last['images']) == 1 and last['images'][0]['type'] in ('image/jpeg', 'image/png') and last['images'][0]['data'], '網頁版提問含重述、【核對】及相片')
    check('承鏈' in last['prompt'] and '替換測試' in last['prompt'] and '淨效益轉負' in last['prompt'] and '領域機制' in last['prompt'], '提問要求首尾承接的推理鎖鏈、負收益臨界、替換測試、領域機制')
    check('逐環自查' in last['prompt'] and '可觀察的預測' in last['prompt'], '提問要求鎖鏈逐環自查，事實型主張以可觀察預測收尾')
    check('[已檢索確認]' in last['prompt'] and '[讀者貼入原文]' in last['prompt'] and '[未驗證—缺來源]' in last['prompt'] and '[原書主張]' in last['prompt'] and '[讀者拆解]' in last['prompt'], '提問含書籍事實與核心概念閘門來源標籤及原書／拆解區分')
    check('鏈1：' in last['prompt'] and '鏈5：' in last['prompt'] and '五環鎖鏈' in last['prompt'], '提問要求讀者視角第一性原理五環鎖鏈')
    check('答覆來源：Gemini · gemini-4-hydrogen-20261112' in page.inner_text('#records'), '記錄下方顯示 API 實際回傳模型名稱')
    check(last.get('search') is True and '後端獨立檢索提供證據包' in last['prompt'] and '你不能上網' not in last['prompt'], '網頁版核對交由後端獨立檢索提供證據包，模型不假裝自行上網')
    check('網上來源 1 個' in page.inner_text('#records'), '記錄顯示網上來源（只留 http 連結）')
    say = page.inner_text('#say')
    check('覆蓋 2/3' in say and '講錯 1' in say, '網頁版答覆解析出覆蓋和講錯')
    check(page.evaluate("localStorage.getItem('reading-log:api-pass')") == 'secret', '通行碼記在 reading-log: 前綴鍵')
    page.reload()
    page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
    check(page.input_value('#pass') == 'secret', '重新載入後記得通行碼，記錄仍在')

    # 新書推介：有通行碼、未有推介 → 打開即自動搜尋一次，並顯示實際模型名稱
    page.wait_for_function("document.getElementById('recsText').textContent.includes('新書甲')")
    rc = [c for c in calls if '你是選書顧問' in c['prompt']]
    check(len(rc) == 1 and '測試之書' in rc[0]['prompt'] and '不限任何圖書館' in rc[0]['prompt'] and not rc[0]['images'], '自動推介：用獨立檢索、帶已讀書目、不限圖書館')
    check('模型：gemini-4-hydrogen-20261112' in page.inner_text('#recsSay'), '新書推介顯示 API 實際回傳模型名稱')
    links = page.eval_on_selector_all('#recsSrc a', 'as => as.map(a => a.href)')
    check(links == ['https://example.com/new-book'], '推介來源只顯示 http 連結')
    check(page.evaluate("JSON.parse(localStorage.getItem('reading-log:recs')).text").startswith('書名：新書甲'), '推介存在 reading-log: 前綴鍵')
    page.reload()
    page.wait_for_function("document.getElementById('recsText').textContent.includes('新書甲')")
    page.wait_for_timeout(500)
    check(len([c for c in calls if '你是選書顧問' in c['prompt']]) == 1, '一星期內重新打開不會再搜尋')
    check(page.evaluate("+localStorage.getItem('reading-log:recs-tried') > 0"), '記錄上次自動搜尋時間（失敗也不會每次打開都重試）')
    page.click('#recsBtn')
    page.wait_for_function("document.getElementById('recsSay').textContent.includes('更新於')")
    check(len([c for c in calls if '你是選書顧問' in c['prompt']]) == 2, '按「更新推介」即重新搜尋')

    # 模式 B 純文字篩書（網頁版免附相片，只填書名）
    check(page.is_hidden('#screenBookWrap') and last.get('mode') == 'A', '內文頁模式隱藏篩書書名欄並標記 mode=A')
    page.check('#modeB')
    page.uncheck('#autoDg')
    check(page.is_visible('#screenBookWrap') and page.is_disabled('#askBtn'), '篩書模式無相片無書名時停用按鈕')
    page.fill('#screenBook', '純文字測試書')
    check(page.is_enabled('#askBtn') and page.inner_text('#askBtn') == '篩書：核心主張', '網頁版模式 B 填書名即可免附相片純文字篩書')
    n_txt = len(calls)
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('records').textContent.includes('純文字測試書')")
    txt_call = calls[n_txt]
    check(txt_call.get('mode') == 'B' and txt_call.get('images') == [] and txt_call.get('query') == '純文字測試書', '純文字篩書送出 mode=B、空 images 與書名 query')

    # 篩書一鍵（附封面圖）：循序 3 批（4+4+2）＋批間冷卻間隔＋漏項次輪循序補齊
    page.check('#autoDg')
    page.fill('#screenBook', '測試之書')
    page.set_input_files('#file', img)
    check(page.inner_text('#askBtn') == '篩書：核心主張＋十種視覺筆記', '篩書按鈕預設同時生成十種視覺筆記')
    n0 = len(calls)
    dg_events.clear()
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('dgAllSay').textContent.includes('已生成 10 種')", timeout=20000)
    b_call = calls[n0]
    check(b_call.get('mode') == 'B' and b_call.get('query') == '測試之書' and '用戶指明的篩書書名／線索：測試之書' in b_call['prompt'] and page.input_value('#screenBook') == '', '篩書模式同時送出 mode=B 與書名 query 供 Stage 1 檢索，儲存後自動清空')
    dg_sizes = [len(ev[1]) for ev in dg_events]
    dg_gaps = [dg_events[i][0] - dg_events[i - 1][0] for i in range(1, len(dg_events))]
    check(dg_sizes == [4, 4, 2, 1] and all(g >= 0.06 for g in dg_gaps), f'一按篩書：循序 3 批（4+4+2）加漏項補齊（1），批間有冷卻間隔（實際：{dg_sizes}，間隔：{[round(g, 3) for g in dg_gaps]}）')
    dg = [c for c in calls[n0:] if '===版式：/' in c['prompt']]
    check(not any(c['images'] for c in dg) and all('篩書' in c['prompt'] for c in dg), '視覺筆記不附相片且帶篩書脈絡')
    check(page.evaluate("document.querySelectorAll('.dg-chip.has').length") == 10 and page.inner_text('#dgAllBtn') == '全部重新生成', '十種版式全部儲存')
    check('模型：gemini-4-hydrogen-20261112' in page.inner_text('.dg-slide[data-kind=visualnotes]'), '視覺筆記頁底顯示 API 實際回傳模型名稱')
    check('已生成 10 種' in page.inner_text('#say'), '上載區顯示完成')
    page.uncheck('#autoDg')
    check(page.inner_text('#askBtn') == '篩書：核心主張', '取消剔選就只篩書')
    check(not errors, '網頁版沒有 JavaScript 錯誤' + (('：' + errors[0]) if errors else ''))
    ctx.close()
    client_timeout_check(b, img)


def client_timeout_check(b, img):
    """真實瀏覽器 fetch 逾時（前端逾時）測試：避免 sync Playwright route sleep 阻塞。"""
    import http.server
    import threading
    import time

    html_bytes = (ROOT / 'index.html').read_bytes()

    class SlowHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path.startswith('/api/ask'):
                body = json.dumps({
                    'app': '睇書記錄', 'configured': True, 'maxImages': 4,
                    'providers': ['gemini'], 'model': 'gemini-4-hydrogen',
                    'modelName': 'Gemini 4 Hydrogen', 'region': 'iad1',
                    'maxDuration': 120, 'serverTimeoutMs': 90000, 'fetchTimeoutMs': 120,
                    'digestBatchSize': 4, 'digestGapMs': 80
                }).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(html_bytes)))
            self.end_headers()
            self.wfile.write(html_bytes)

        def do_POST(self):
            length = int(self.headers.get('Content-Length', '0'))
            if length:
                self.rfile.read(length)
            time.sleep(0.45)
            try:
                self.send_response(200)
                self.send_header('Content-Type', 'application/x-ndjson')
                self.end_headers()
                self.wfile.write(b'{"done":true}\n')
            except (BrokenPipeError, ConnectionResetError):
                pass

    slow = http.server.ThreadingHTTPServer(('127.0.0.1', 0), SlowHandler)
    t = threading.Thread(target=slow.serve_forever, daemon=True)
    t.start()
    try:
        ctx = b.new_context()
        page = ctx.new_page()
        page.goto(f'http://127.0.0.1:{slow.server_port}/index.html')
        page.wait_for_function("document.getElementById('whereAmI').textContent.includes('網頁版')")
        page.fill('#pass', 'secret')
        page.set_input_files('#file', img)
        page.fill('#note', NOTE)
        page.click('#askBtn')
        page.wait_for_function("document.getElementById('say').textContent.includes('類型：前端逾時')", timeout=5000)
        say_ct = page.inner_text('#say')
        check('模型：gemini-4-hydrogen' in say_ct and 'HTTP：無回應' in say_ct and '耗時：' in say_ct, '前端逾時顯示類型：前端逾時、模型、HTTP：無回應與耗時')
        ctx.close()
    finally:
        slow.shutdown()
        slow.server_close()


def api_check():
    """api/ask.js：用假 Stage 1 檢索與假 Gemini 4 Hydrogen 伺服器測試，不花額度。"""
    if not (ROOT / 'node_modules' / '@google' / 'genai').exists():
        subprocess.run(['npm', 'install', '--silent'], cwd=ROOT, check=True)
    r = subprocess.run(['node', 'tests/api_check.mjs'], cwd=ROOT, capture_output=True, text=True, timeout=60)
    if r.returncode:
        check(False, 'api/ask.js 可執行：' + r.stderr[-400:])
        return
    o = json.loads(r.stdout)
    check(o['unconfiguredOnlyLegacyGet'] is False and o['unconfiguredOnlyLegacyPost'] == 503 and o['unconfiguredGet'] is False and o['unconfiguredPost'] == 503, 'API：只有舊引擎 Key 或缺 GEMINI_API_KEY 時拒絕（單一引擎原則）')
    cfg = o['cfg']
    check(cfg['configured'] is True and cfg['providers'] == ['gemini'] and cfg['model'] == 'gemini-4-hydrogen' and cfg['modelName'] == 'Gemini 4 Hydrogen' and cfg['region'] == 'iad1' and cfg['maxDuration'] == 120 and cfg['serverTimeoutMs'] == 90000 and cfg['fetchTimeoutMs'] == 125000 and cfg['digestBatchSize'] == 4 and cfg['digestGapMs'] == 4000, 'API：GET 回報單一引擎 gemini-4-hydrogen、美國 iad1 區域、120/90/125 秒逾時與防限流參數')
    check(o['wrongPass'] == 401 and o['noPrompt'] == 400 and o['tooMany'] == 413 and o['badType'] == 400, 'API：通行碼、無效提問和相片被拒')
    check(o['okStatus'] == 200 and o['okHeaders'] == {'tier': 'user_text', 'pool': 'gemini', 'provider': 'gemini', 'model': 'gemini-4-hydrogen'} and o['lines'][0] == {'status': 'thinking', 'model': 'gemini-4-hydrogen'}, 'API：串流立即回傳 thinking 狀態並於標頭回報檢索層級與單一模型')
    done = o['lines'][-1]
    check(done.get('done') is True and done.get('provider') == 'gemini' and done.get('model') == 'gemini-4-hydrogen-20261112' and done.get('requestedModel') == 'gemini-4-hydrogen' and done.get('skipped') == [], 'API：回報 API 實際回傳的 modelVersion 並維持無降級')
    check('gemini-4-hydrogen:streamGenerateContent' in o['path'] and o['key'] == 'test-key' and o['legacyCalls'] == 0, 'API：即使設有舊引擎／錯誤模型環境變數，仍只呼叫官方 gemini-4-hydrogen')
    check(o['parts'][0] == {'inlineData': {'mimeType': 'image/png', 'data': 'AAAA'}} and o['parts'][-1] == {'text': '提問'}, 'API：相片在前、提問在後')
    check(o['config'].get('thinkingConfig') == {'thinkingLevel': 'XHIGH'} and o['config'].get('maxOutputTokens') == 65536, 'API：預設要求 XHIGH 思考深度與 65536 輸出上限')
    check(o['minimalConfig'].get('thinkingConfig') == {'thinkingLevel': 'XHIGH'}, 'API：GEMINI_THINKING=MINIMAL 安全退回 XHIGH')
    check('gemini-4-hydrogen:streamGenerateContent' in o['lightReq']['path'] and o['lightReq']['config'].get('thinkingConfig') == {'thinkingLevel': 'MEDIUM'} and o['lightReq']['config'].get('maxOutputTokens') == 32768, 'API：light 請求（視覺筆記）仍呼叫 gemini-4-hydrogen，改用 MEDIUM 與 32768')
    check({k: o['long'][k] for k in ('done', 'truncated', 'stop')} == {'done': True, 'truncated': True, 'stop': 'MAX_TOKENS'}, 'API：答覆過長標示截短')
    check(o['blocked'].get('error') == 'refused' and o['empty'].get('error') == 'upstream', 'API：安全封鎖回報 refused、空回覆回報 upstream')
    check(o['nothink'].get('done') is True and len(o['nothinkPaths']) == 2 and all('gemini-4-hydrogen' in p for p in o['nothinkPaths']), 'API：不接受 thinking_level 時於同一模型重試')
    check(o['quota']['last'].get('error') == 'rate_limited' and o['quota']['last'].get('model') == 'gemini-4-hydrogen' and o['quota']['last'].get('status') == 429 and isinstance(o['quota']['last'].get('elapsedMs'), (int, float)) and o['quota']['llmCalls'] == 1, 'API：429 限流回報 rate_limited、status 429 與 elapsedMs 且零降級')
    check(o['err503']['last'].get('error') == 'upstream' and o['err503']['last'].get('status') == 503 and isinstance(o['err503']['last'].get('elapsedMs'), (int, float)) and o['err503']['llmCalls'] == 1 and o['err404']['last'].get('error') == 'model_unavailable' and o['err404']['last'].get('status') == 404 and isinstance(o['err404']['last'].get('elapsedMs'), (int, float)) and o['err404']['llmCalls'] == 1, 'API：503 與 404 透傳 status 與 elapsedMs 且零降級')
    check(o['region400']['last'].get('error') == 'region_blocked' and o['region400']['last'].get('status') == 400 and isinstance(o['region400']['last'].get('elapsedMs'), (int, float)) and o['region400']['llmCalls'] == 1 and o['region403']['last'].get('error') == 'region_blocked' and o['region403']['last'].get('status') == 403 and isinstance(o['region403']['last'].get('elapsedMs'), (int, float)) and o['region403']['llmCalls'] == 1, 'API：400/403 區域限制回報 region_blocked、status 與 elapsedMs 且零降級')
    check(o['timeout']['last'].get('error') == 'server_timeout' and o['timeout']['last'].get('status') == 504 and isinstance(o['timeout']['last'].get('elapsedMs'), (int, float)) and 'This operation was aborted' not in str(o['timeout']['last'].get('detail', '')) and o['timeout']['llmCalls'] == 1, 'API：後端逾時回報 server_timeout、HTTP 504 與耗時，不外洩原始 abort 字串')
    check(o['searchTools'] is None and o['plainTools'] is None, 'API：徹底剝離 Gemini googleSearch 工具綁定，純推理執行')
    uris = [s['uri'] for s in o['search'].get('sources', [])]
    check(uris.count('https://example.com/a') == 1 and 'https://example.com/a/' not in uris and 'https://example.com/review-1' in uris and 'ReadingLog/1.0' in o.get('openlibUa', ''), 'API：Stage 1 跨層來源去重並附合規 User-Agent')
    check(o['searchHeaders'] == {'tier': 'L0+L1(ddg+jina)', 'provider': 'gemini'} and o['search'].get('retrieval') == 'L0+L1(ddg+jina)', 'API：回報 L0+L1(ddg+jina) 檢索層級與單一供應商')
    sc = o['shortCircuit']
    check(sc['tierHeader'] == 'short_circuit' and sc['providerHeader'] == 'none' and sc['llmCalls'] == 0 and sc['s1Calls'] > 0 and '[未驗證—缺來源]' in sc['text'] and sc['done'].get('provider') == 'none', 'API：零來源確定性短路不呼叫 LLM 直接回傳 [未驗證—缺來源]')
    ut = o['userTextBranch']
    check(ut['tierHeader'] == 'user_text' and ut['s1Calls'] == 0 and '[讀者貼入原文]' in ut['sentPrompt'], 'API：分流 A（足夠貼入原文）跳過網頁搜尋並標記 [讀者貼入原文]')
    uj = o['urlJinaBranch']
    check(uj['tierHeader'] == 'url_jina' and len(uj['jinaPaths']) == 1 and '[已檢索確認]' in uj['sentPrompt'], 'API：分流 B（書評網址）經 r.jina.ai 擷取正文並標記 [已檢索確認]')
    ec = o['evidenceCompression']
    check(ec['tierHeader'] == 'L0+L1(ddg+jina)' and 1000 < ec['packLength'] <= 3500 and ec['packLength'] == ec['debugChars'] and ec['hasVerifiedTag'] and ec['hasRefusalRule'], 'API：Stage 1 證據包去重編號並硬截斷於 3,500 字元以內')
    l0 = o['l0OnlyGate']
    check(l0['tierHeader'] == 'L0' and '僅命中 L0 公共書目底盤' in l0['sentPrompt'] and '補拍目錄／前言或貼上任一篇書評網址' in l0['sentPrompt'], 'API：僅命中 L0 時強制其餘論點標 [未驗證—缺來源] 並提示補拍目錄或貼網址')
    check(o['ddgBlockedGraceful'].get('done') is True and o['serperPreferred'].get('retrieval') == 'L0+L1(serper+jina)', 'API：DDG 封鎖靜默降級不崩潰，有 SERPER_API_KEY 時優先採用')
    l0r = o['l0RichSkipL1']
    check(l0r['tierHeader'] == 'L0' and l0r['ddgCalls'] == 0 and 1000 < l0r['evidenceChars'] <= 3500, 'API：L0 資訊充足時條件式跳過 L1 網頁補位並截斷於 3,500 字元內')
    ma = o['modeAImageSkip']
    check(ma['tierHeader'] == 'user_text' and ma['s1Calls'] == 0 and '[讀者貼入原文]' in ma['sentPrompt'], 'API：模式 A（內文頁圖片）即使附書名仍嚴格跳過網頁搜尋')
    mb = o['modeBCoverSerpApi']
    check(mb['tierHeader'] == 'cover+L0+L1(serpapi+jina)' and mb['serpApiCalled'] and mb['hasInlineImage'] and '[已檢索確認]' in mb['sentPrompt'], 'API：模式 B（僅拍封面圖片＋附帶書名）允許走 L0＋SerpApi＋Jina 補證據包並保留封面圖')
    mt = o['modeBTextOnly']
    check(mt['tierHeader'] == 'L0+L1(ddg+jina)' and mt['llmCalls'] == 1 and mt['hasInlineImage'] is False and '[已檢索確認]' in mt['sentPrompt'], 'API：模式 B 純文字篩書（無附圖）走 Stage 1 檢索並交 gemini-4-hydrogen 分析')
    check(o['modeBCoverPromptHint']['tierHeader'] == 'cover+L0+L1(ddg+jina)' and o['modeBNoTitleNoLeak']['tierHeader'] == 'user_text' and o['modeBNoTitleNoLeak']['s1Calls'] == 0 and o['modeBCoverMissFallback']['tierHeader'] == 'user_text' and o['modeBCoverMissFallback']['llmCalls'] == 1, 'API：模式 B 支援提示詞書名免 Key 補位、未填書名不誤搜舊書、檢索零命中退回讀圖不丟棄封面')

if __name__ == '__main__':
    main()

