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

        # 拆書分析：不需重述，單次輸出三大區塊
        page.check('#modeB')
        check(page.is_hidden('#noteWrap'), '拆書模式隱藏重述欄')
        page.set_input_files('#file', img)
        page.click('#copyBtn')
        page.wait_for_function("document.querySelectorAll('#records article').length >= 2 || document.getElementById('records').textContent.includes('2')")
        clip = page.evaluate('navigator.clipboard.readText()')
        check(all(k in clip for k in ['【區塊 1：原書視角】', '【區塊 2：以我角度】', '【區塊 3：蘇格拉底式提問】', '6 個核心概念', 'Entry Filter', 'Validation Loop', '資訊不足／無法確認', '無法確認全書內容']), '拆書提問含三大區塊、6 個核心概念、五步管線與防幻覺閘門')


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
    """Vercel 網頁版：/api/ask 存在時，使用 Google 官方 Gemini 4 Hydrogen 單一引擎（預設思考檔位 medium）。"""
    import time
    MODEL = 'gemini-4-hydrogen'
    MODEL_VER = 'gemini-4-hydrogen-20261112'
    MODEL_TAG = MODEL_VER + ' (medium)'
    calls = []
    dg_events = []

    def sse_body(items):
        return ''.join('data: ' + json.dumps(x, ensure_ascii=False) + '\n\n' for x in items)

    def handle(route):
        r = route.request
        if r.method == 'GET':
            return route.fulfill(status=200, content_type='application/json', body=json.dumps({
                'app': '睇書記錄', 'configured': True, 'maxImages': 3,
                'providers': ['gemini'],
                'model': MODEL, 'modelName': 'Gemini 4 Hydrogen',
                'thinkingLevel': 'medium', 'digestThinkingLevel': 'medium',
                'allowedThinkingLevels': ['medium', 'low'],
                'maxOutputTokens': 16384,
                'region': 'iad1', 'maxDuration': 180, 'serverTimeoutMs': 165000, 'totalBudgetMs': 175000, 'fetchTimeoutMs': 180000,
                'digestBatchSize': 4, 'digestGapMs': 80
            }))
        body = json.loads(r.post_data)
        calls.append(body)
        req_lv = body.get('thinkingLevel') if body.get('thinkingLevel') in ('medium', 'low') else 'medium'
        if body.get('pass') != 'secret':
            return route.fulfill(status=401, content_type='application/json', body=json.dumps({
                'error': 'bad_pass', 'model': MODEL, 'thinkingLevel': req_lv, 'status': 401, 'ttftMs': None, 'elapsedMs': 5
            }))
        if STATE.get('err') == 'rate_limited':
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([{
                'error': 'rate_limited', 'detail': MODEL + ' 429 [每分鐘上限] Quota exceeded PerMinute',
                'model': MODEL, 'thinkingLevel': req_lv, 'status': 429, 'ttftMs': None, 'elapsedMs': 320
            }]))
        if STATE.get('err') == 'region_blocked':
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([{
                'error': 'region_blocked', 'detail': MODEL + ' 400 User location is not supported',
                'model': MODEL, 'thinkingLevel': req_lv, 'status': 400, 'ttftMs': None, 'elapsedMs': 280
            }]))
        if STATE.get('err') == 'server_timeout':
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([{
                'error': 'server_timeout', 'detail': '後端等待 Gemini 回應逾時（超過 165 秒）',
                'model': MODEL, 'thinkingLevel': req_lv, 'status': 504, 'ttftMs': None, 'elapsedMs': 165100
            }]))
        if STATE.get('err') == 'raw_504':
            return route.fulfill(status=504, content_type='text/plain', body='FUNCTION_INVOCATION_TIMEOUT')
        if 'EMPTY' in body.get('prompt', '') or STATE.get('empty'):
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
                {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 10},
                {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': None, 'elapsedMs': 150}
            ]))
        if '你是選書顧問' in body.get('prompt', ''):
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': 120, 'elapsedMs': 410, 'sources': [{'title': '出版社新書頁', 'uri': 'https://example.com/new-book'}, {'title': '壞連結', 'uri': 'javascript:alert(1)'}]}
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
                {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 5},
                {'t': RECS, 'ttftMs': 120},
                done
            ]))
        kinds = re.findall(r'^===版式：/([a-z]+)===', body.get('prompt', ''), re.M)
        if kinds:
            STATE['dg'] = STATE.get('dg', 0) + 1
            dg_events.append((time.monotonic(), list(kinds)))
            if STATE['dg'] == 1:
                kinds = [k for k in dg_events[-1][1] if k != 'themes']   # 第 1 批故意漏 1 種，測試循序補齊
            text = '<think>內部思考</think>\n```\n' + ''.join('===版式：/' + k + '===\n' + DG_BODY + '\n' for k in kinds) + '```\n'
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': 180, 'elapsedMs': 600}
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
                {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 5},
                {'t': text, 'ttftMs': 180},
                done
            ]))
        if body.get('query') == '純文字測試書':
            text_ans = (
                '書名：純文字測試書｜作者：未能判斷｜辨識把握度：低\n類型：論點書\n'
                '資訊不足／無法確認：無法確認全書內容，建議補拍目錄頁、封底簡介或貼上段落再分析\n\n'
                '【區塊 1：原書視角】\n[未驗證—缺來源] 資訊不足／無法確認：目前缺乏足夠來源，請補拍目錄頁、封底簡介或貼上段落再分析。\n\n'
                '【區塊 2：以我角度】\n[未驗證—缺來源] 暫不推演五步閱讀管線，建議補拍後再分析。\n\n'
                '【區塊 3：蘇格拉底式提問】\n1. 你預計用什麼標準決定是否繼續花時間查這本書？\n2. 若只補拍一頁來驗證價值，你會選目錄還是封底？'
            )
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': 210, 'elapsedMs': 520, 'retrieval': 'direct', 'skipped': [], 'sources': []}
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
                {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 5},
                {'t': text_ans, 'ttftMs': 210},
                done
            ]))
        if body.get('mode') == 'B':
            b_ans = (
                '書名：測試之書｜作者：Anders Ericsson｜辨識把握度：高\n類型：論點書\n\n'
                '【區塊 1：原書視角】\n'
                '1. 作者思維：從可訓練機制解釋專家表現。\n'
                '2. 書中重點：高槓桿進步仰賴明確目標與即時回饋。\n'
                '3. 6 個核心概念：\n'
                '概念1 刻意練習：有目標的挑戰｜關鍵機制／例子：學習區與即時回饋\n'
                '概念2 心理表徵：內化判斷標準｜關鍵機制／例子：棋手復盤\n'
                '概念3 學習區：略高於現況｜關鍵機制／例子：逐級提升難度\n'
                '概念4 即時回饋：縮短修正迴路｜關鍵機制／例子：教練糾錯\n'
                '概念5 專注投入：高強度監控｜關鍵機制／例子：單點突破\n'
                '概念6 持續修正：依錯誤調整方法｜關鍵機制／例子：刻意改錯\n\n'
                '【區塊 2：以我角度】\n'
                '1. Entry Filter（進入過濾器）：值得精讀回饋機制章節。\n'
                '2. Comprehension（準確理解）：真實因果鏈在修正速度而非時數。\n'
                '3. Deconstruction（解構）：在缺乏客觀回饋的領域容易失效。\n'
                '4. Reconstruction（重構）：把六概念重組為每週最小回饋迴路。\n'
                '5. Validation Loop（驗證迴路）：連續 3 天記錄錯誤率變化。\n\n'
                '【區塊 3：蘇格拉底式提問】\n'
                '1. 你目前的練習是在累積重複次數，還是有針對性修正弱點？\n'
                '2. 若本週只能保留一個可被外部驗證的回饋指標，你會選哪一個？'
            )
            done = {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': 310, 'elapsedMs': 890, 'retrieval': 'direct', 'skipped': [], 'sources': []}
            return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
                {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 5},
                {'t': b_ans, 'ttftMs': 310},
                done
            ]))
        return route.fulfill(status=200, content_type='text/event-stream; charset=utf-8', body=sse_body([
            {'status': 'thinking', 'model': MODEL, 'thinkingLevel': req_lv, 'ttftMs': None, 'elapsedMs': 5},
            {'t': ANSWER[:30], 'ttftMs': 140},
            {'t': ANSWER[30:]},
            {'done': True, 'truncated': False, 'provider': 'gemini', 'model': MODEL_VER, 'thinkingLevel': req_lv, 'status': 200, 'ttftMs': 140, 'elapsedMs': 420, 'retrieval': 'user_text', 'skipped': [], 'sources': [{'title': '書評甲', 'uri': 'https://example.com/review'}, {'title': '壞', 'uri': 'javascript:x'}]}
        ]))

    ctx = b.new_context(permissions=['clipboard-read', 'clipboard-write'])
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/api/ask', handle)
    page.goto(url + 'index.html')
    page.wait_for_function("document.getElementById('whereAmI').textContent.includes('網頁版')")
    check(page.is_visible('#recsCard') and not any('你是選書顧問' in c['prompt'] for c in calls), '網頁版顯示新書推介；未有通行碼不會自動搜尋')
    where = page.inner_text('#whereAmI')
    api_status0 = page.inner_text('#apiStatus')
    check('Gemini 4 Hydrogen' in where and MODEL + ' (medium)' in where and '思考檔位 medium' in where and '不自動切換其他模型' in where, '頁底顯示單一引擎 Gemini 4 Hydrogen、gemini-4-hydrogen (medium) 與不自動切換承諾')
    check(page.is_visible('#apiStatus') and MODEL + ' (medium)' in api_status0 and 'iad1' in api_status0 and '後端 165 秒／前端 180 秒' in api_status0 and '首字耗時 (TTFT)' in api_status0, '底部狀態列初始顯示模型 (medium)、區域、對齊逾時與 TTFT 欄位')
    check(page.is_visible('#askBtn') and page.is_hidden('#copyBtn') and page.is_visible('#pass') and page.is_visible('#thinkWrap') and page.is_checked('#thinkMedium') and not page.is_checked('#thinkLow'), '網頁版：顯示通行碼與手動思考檔位開關（預設 medium 深度）')
    check(page.query_selector('#retryWrap') is None and page.query_selector('#recsRetryWrap') is None, '移除舊版 OpenRouter／NVIDIA 備援重試鈕')

    # 驗證大尺寸手機原圖（2400x1800 PNG）經 shrink() 壓縮至 <=1280px JPEG 0.8
    page.evaluate("""async () => {
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1800;
      const g = c.getContext('2d'); g.fillStyle = '#336699'; g.fillRect(0, 0, 2400, 1800);
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([blob], 'big.png', {type: 'image/png'}));
      const inp = document.getElementById('file'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    }""")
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
    page.wait_for_function("document.getElementById('say').textContent.includes('類型：Google 限流 429')")
    say_rl = page.inner_text('#say')
    st_rl = page.inner_text('#apiStatus')
    check('Gemini 免費每分鐘／每日上限' in say_rl and '未自動切換其他模型' in say_rl and MODEL + ' (medium)' in say_rl and 'HTTP：429' in say_rl and '首字耗時 (TTFT)：未產出首字' in say_rl and '總耗時：' in say_rl, '429 限流錯誤顯示白話提示、TTFT 與總耗時（含 medium 思考檔位）')
    check(MODEL + ' (medium)' in st_rl and 'HTTP：429' in st_rl and '首字耗時 (TTFT)：未產出首字' in st_rl and '總耗時：0.3 秒' in st_rl, '底部狀態列如實同步 429 錯誤之模型 (medium)、HTTP 429、TTFT 與總耗時')

    STATE['err'] = 'region_blocked'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('類型：地區封鎖')")
    say_rb = page.inner_text('#say')
    check('iad1' in say_rb and MODEL + ' (medium)' in say_rb and 'HTTP：400' in say_rb, '地區封鎖顯示明確原因與模型 (medium)')

    STATE['err'] = 'server_timeout'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('類型：後端逾時')")
    say_st = page.inner_text('#say')
    st_to = page.inner_text('#apiStatus')
    check(MODEL + ' (medium)' in say_st and 'HTTP：504' in say_st and '首字耗時 (TTFT)：未產出首字' in say_st and '總耗時：165.1 秒' in say_st and '手動切換至「low（極速）」' in say_st and page.is_checked('#thinkMedium'), 'SSE 後端逾時顯示 TTFT／總耗時／HTTP 504、提示可手動切 low，且絕不自動降檔')
    check(MODEL + ' (medium)' in st_to and 'HTTP：504' in st_to and '首字耗時 (TTFT)：未產出首字' in st_to and '總耗時：165.1 秒' in st_to, '底部狀態列如實同步後端逾時 HTTP 504、TTFT 與總耗時')

    STATE['err'] = 'raw_504'
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('HTTP：504') && document.getElementById('say').textContent.includes('詳情：HTTP 504')")
    say_r504 = page.inner_text('#say')
    check('類型：後端逾時' in say_r504 and MODEL + ' (medium)' in say_r504 and '總耗時：' in say_r504, '純文字 HTTP 504 平台逾時也分類為後端逾時並顯示診斷欄位')
    STATE['err'] = None

    STATE['empty'] = True
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('say').textContent.includes('沒有回覆')")
    check(page.evaluate("document.querySelectorAll('#records article').length") == 0, '空答覆不會儲存，並顯示原因')
    STATE['empty'] = False

    page.click('#askBtn')
    page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
    last = calls[-1]
    img_info = page.evaluate("""async (im) => {
      const bin = atob(im.data), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u], {type: im.type}));
      const out = {type: im.type, w: bmp.width, h: bmp.height};
      bmp.close();
      return out;
    }""", last['images'][0])
    check(img_info['type'] == 'image/jpeg' and max(img_info['w'], img_info['h']) <= 1280, f'大尺寸 PNG 經 shrink() 壓縮為 <=1280px JPEG（實際：{img_info}）')
    check(NOTE in last['prompt'] and '【核對】' in last['prompt'] and len(last['images']) == 1 and 'model' not in last and last.get('thinkingLevel') == 'medium', '網頁版提問含重述、【核對】、相片與 thinkingLevel=medium，且不送多餘 model 欄位')
    check('承鏈' in last['prompt'] and '替換測試' in last['prompt'] and '淨效益轉負' in last['prompt'] and '領域機制' in last['prompt'], '提問要求首尾承接的推理鎖鏈、負收益臨界、替換測試、領域機制')
    check('逐環自查' in last['prompt'] and '可觀察的預測' in last['prompt'], '提問要求鎖鏈逐環自查，事實型主張以可觀察預測收尾')
    check('[已檢索確認]' in last['prompt'] and '[讀者貼入原文]' in last['prompt'] and '[未驗證—缺來源]' in last['prompt'] and '[原書主張]' in last['prompt'] and '[讀者拆解]' in last['prompt'], '提問含書籍事實與核心概念閘門來源標籤及原書／拆解區分')
    check('鏈1：' in last['prompt'] and '鏈5：' in last['prompt'] and '五環鎖鏈' in last['prompt'], '提問要求讀者視角第一性原理五環鎖鏈')
    rec_txt = page.inner_text('#records')
    st_ok = page.inner_text('#apiStatus')
    check('答覆來源：Gemini · ' + MODEL_TAG + ' · HTTP 200 · 首字 0.1 秒 · 總耗時 0.4 秒' in rec_txt, '記錄下方顯示 Gemini 實際回傳模型、思考檔位、HTTP 200、首字耗時與總耗時')
    check('上次請求成功' in st_ok and MODEL_TAG in st_ok and 'HTTP：200' in st_ok and '首字耗時 (TTFT)：0.1 秒' in st_ok and '總耗時：0.4 秒' in st_ok, '底部狀態列如實顯示成功請求之實際模型 (medium)、HTTP 200、TTFT 與總耗時')
    check(last.get('search') is True and '後端獨立檢索提供證據包' in last['prompt'] and '你不能上網' not in last['prompt'], '網頁版核對交由後端獨立檢索提供證據包，模型不假裝自行上網')
    check('網上來源 1 個' in rec_txt, '記錄顯示網上來源（只留 http 連結）')
    say = page.inner_text('#say')
    check('覆蓋 2/3' in say and '講錯 1' in say, '網頁版答覆解析出覆蓋和講錯')
    check(page.evaluate("localStorage.getItem('reading-log:api-pass')") == 'secret', '通行碼記在 reading-log: 前綴鍵')
    page.reload()
    page.wait_for_function("document.getElementById('records').textContent.includes('測試之書')")
    check(page.input_value('#pass') == 'secret', '重新載入後記得通行碼，記錄仍在')

    # 新書推介：自動搜尋＋顯示實際回傳模型與思考檔位
    page.wait_for_function("document.getElementById('recsText').textContent.includes('新書甲')")
    rc = [c for c in calls if '你是選書顧問' in c['prompt']]
    check(len(rc) == 1 and '測試之書' in rc[0]['prompt'] and '不限任何圖書館' in rc[0]['prompt'] and not rc[0]['images'], '自動推介：用獨立檢索、帶已讀書目、不限圖書館')
    check('模型：' + MODEL_TAG in page.inner_text('#recsSay'), '新書推介顯示 API 實際回傳模型與思考檔位')
    links = page.eval_on_selector_all('#recsSrc a', 'as => as.map(a => a.href)')
    check(links == ['https://example.com/new-book'], '推介來源只顯示 http 連結')
    check(page.evaluate("JSON.parse(localStorage.getItem('reading-log:recs')).text").startswith('書名：新書甲'), '推介存在 reading-log: 前綴鍵')
    page.reload()
    page.wait_for_function("document.getElementById('recsText').textContent.includes('新書甲')")
    page.wait_for_timeout(500)
    check(len([c for c in calls if '你是選書顧問' in c['prompt']]) == 1, '一星期內重新打開不會再搜尋')
    check(page.evaluate("+localStorage.getItem('reading-log:recs-tried') > 0"), '記錄上次自動搜尋時間')

    # 模式 B：已移除 #autoDg，按鈕改為「開始拆書分析」，不偷塞外部搜尋（search=false），支援手動切 low（極速）
    check(page.is_hidden('#screenBookWrap') and last.get('mode') == 'A', '內文頁模式隱藏篩書書名欄並標記 mode=A')
    page.check('#modeB')
    check(page.query_selector('#autoDg') is None and page.inner_text('#askBtn') == '開始拆書分析', '網頁版已移除 #autoDg 並將模式 B 按鈕改為「開始拆書分析」')
    check(page.is_visible('#screenBookWrap') and page.is_disabled('#askBtn'), '拆書模式無相片無書名時停用按鈕')
    page.fill('#screenBook', '純文字測試書')
    check(page.is_enabled('#askBtn') and page.inner_text('#askBtn') == '開始拆書分析', '網頁版模式 B 填書名即可免附相片純文字拆書')
    page.click('label:has(#thinkLow)')
    check(page.is_checked('#thinkLow') and '思考檔位 low' in page.inner_text('#whereAmI'), '手動切換為 low（極速）並同步更新頁底提示')
    n_txt = len(calls)
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('records').textContent.includes('純文字測試書')")
    check(calls[n_txt].get('images') == [] and calls[n_txt].get('query') == '純文字測試書' and calls[n_txt].get('search') is False and calls[n_txt].get('thinkingLevel') == 'low' and not any('===版式：/' in c['prompt'] for c in calls[n_txt:]), '手動切 low 純文字拆書送出 thinkingLevel=low、search=false，單次請求且不自動觸發視覺筆記')
    low_art = page.locator('#records article', has_text='純文字測試書').first
    low_meta = low_art.locator('.an-meta').inner_text()
    low_chk = low_art.locator('.chk').inner_text()
    check('作者：未能判斷' in low_meta and low_art.locator('.tag.warn', has_text='辨識把握度：低').count() == 1 and '資訊不足／無法確認' in low_chk and '無法確認全書內容' in low_chk, '低把握度拆書結果渲染完整頂部辨識列（含作者：未能判斷）、.tag.warn 與資訊不足／無法確認警告')
    check('答覆來源：Gemini · ' + MODEL_VER + ' (low) · HTTP 200 · 首字 0.2 秒 · 總耗時 0.5 秒' in low_art.inner_text(), '手動 low 拆書如實顯示 (low)、HTTP 200、首字與總耗時')

    # 手動切回 medium（深度），驗證多圖補拍（1–3 張上限＋逐張移除）＋高把握度 3 大區塊折疊卡片
    page.click('label:has(#thinkMedium)')
    check(page.is_checked('#thinkMedium'), '可手動切回 medium（深度）')
    page.fill('#screenBook', '測試之書')
    page.set_input_files('#file', img)
    check(page.locator('#preview .thumb-item').count() == 1, '上載第 1 張相片')
    page.set_input_files('#file', [img, img])
    check(page.locator('#preview .thumb-item').count() == 3, '可續傳補拍至上限 3 張')
    page.set_input_files('#file', img)
    check(page.locator('#preview .thumb-item').count() == 3, '第 4 張仍限制在最多 3 張')
    page.locator('#preview .thumb-rm').first.click()
    check(page.locator('#preview .thumb-item').count() == 2, '可點縮圖移除鈕刪至 2 張')
    n0 = len(calls)
    dg_events.clear()
    page.click('#askBtn')
    page.wait_for_function("document.getElementById('records').textContent.includes('Anders Ericsson')")
    b_call = calls[n0]
    check(b_call.get('mode') == 'B' and b_call.get('search') is False and b_call.get('thinkingLevel') == 'medium' and len(b_call.get('images', [])) == 2 and b_call.get('query') == '測試之書' and '用戶指明的篩書書名／線索：測試之書' in b_call['prompt'] and page.input_value('#screenBook') == '', '拆書模式送出 2 張補拍圖、mode=B、search=false、thinkingLevel=medium 與 query，儲存後自動清空書名欄')
    check(not any('===版式：/' in c['prompt'] for c in calls[n0:]), '模式 B 絕不自動觸發十種視覺筆記')

    hi_art = page.locator('#records article', has_text='Anders Ericsson').first
    check(hi_art.locator('.an-meta').count() == 1 and 'Anders Ericsson' in hi_art.locator('.an-meta').inner_text() and '辨識把握度：高' in hi_art.locator('.an-meta').inner_text(), '高把握度拆書顯示區塊 0 頂部辨識列')
    check(hi_art.locator('.an-jbtn').count() == 3 and hi_art.locator('details.an-sec').count() == 3, '拆書完成後渲染 3 個快速跳轉鈕與 3 個可折疊區塊')
    check('答覆來源：Gemini · ' + MODEL_TAG + ' · HTTP 200 · 首字 0.3 秒 · 總耗時 0.9 秒' in hi_art.inner_text(), '拆書結果底部顯示 Gemini 實際回傳模型、思考檔位、HTTP 200、首字與總耗時')

    # 一鍵複製全文（Markdown）
    hi_art.locator('button:has-text("一鍵複製全文（Markdown）")').click()
    hi_art.locator('.copy-tip[role="status"]').wait_for(state='visible')
    page.wait_for_function("document.querySelector('#records').textContent.includes('已複製 Markdown')")
    md_clip = page.evaluate('navigator.clipboard.readText()')
    check(all(k in md_clip for k in ['# 《測試之書》', '## 區塊 1：原書視角', '## 區塊 2：以我角度（五步閱讀管線）', '## 區塊 3：蘇格拉底式提問']), '一鍵複製全文（Markdown）含完整標題與三大區塊')
    check('已複製 Markdown' in hi_art.locator('.copy-tip[role="status"]').inner_text(), '.copy-tip[role="status"] 顯示已複製 Markdown')

    # 升級為模型卡：以區塊 2（五步閱讀管線）作為參考內容
    hi_art.locator('button:has-text("升級為模型卡")').click()
    page.wait_for_selector('#cardForm:not([hidden])')
    check('參考：答覆中的五步閱讀管線' in page.inner_text('#cfSource'), '三大區塊拆書結果升級模型卡時正確帶入五步閱讀管線參考')
    page.click('#cfCancel')
    page.wait_for_selector('#cardForm', state='hidden')
    page.click('#tabLog')

    # 純手動點擊「一鍵生成全部十種」：仍循序 3 批（4+4+2）＋批間冷卻間隔＋進度文字＋漏項補齊
    page.click('#dgBooks button:has-text("測試之書")')
    page.evaluate("""() => {
      window.__dgProgress = [];
      const el = document.getElementById('dgAllSay');
      new MutationObserver(() => window.__dgProgress.push(el.textContent)).observe(el, {childList: true, characterData: true, subtree: true});
    }""")
    n_dg = len(calls)
    dg_events.clear()
    page.click('#dgAllBtn')
    page.wait_for_function("document.getElementById('dgAllSay').textContent.includes('已生成 10 種')", timeout=20000)
    dg_msgs = page.evaluate("window.__dgProgress")
    check(any('視覺筆記第 1/3 批生成中' in t for t in dg_msgs), '手動一鍵生成顯示「視覺筆記第 1/3 批生成中」')
    dg_sizes = [len(ev[1]) for ev in dg_events]
    dg_gaps = [dg_events[i][0] - dg_events[i - 1][0] for i in range(1, len(dg_events))]
    check(dg_sizes == [4, 4, 2, 1] and all(g >= 0.06 for g in dg_gaps), f'手動一鍵生成：循序 3 批（4+4+2）加漏項補齊（1），批間有冷卻間隔（實際：{dg_sizes}，間隔：{[round(g, 3) for g in dg_gaps]}）')
    dg = [c for c in calls[n_dg:] if '===版式：/' in c['prompt']]
    check(not any(c['images'] for c in dg) and all(c.get('light') is True for c in dg) and all('拆書／篩書' in c['prompt'] for c in dg), '視覺筆記不附相片、標記 light=true 且帶拆書／篩書脈絡')
    check(page.evaluate("document.querySelectorAll('.dg-chip.has').length") == 10 and page.inner_text('#dgAllBtn') == '全部重新生成', '十種版式（含 <think> 與 code fence 容錯）全部解析儲存')
    check('模型：' + MODEL_TAG in page.inner_text('.dg-slide[data-kind=visualnotes]'), '視覺筆記頁底顯示實際回傳模型與思考檔位')
    check(not errors, '網頁版沒有 JavaScript 錯誤' + (('：' + errors[0]) if errors else ''))
    ctx.close()
    client_timeout_check(b, img)
    vercel_no_downgrade_check(b, img)


def vercel_no_downgrade_check(b, img):
    """Vercel 網域（正式與 Preview）強制直連後端 API，嚴禁因探測失敗或 configured:false 靜默退回 GitHub 版。"""
    html_text = (ROOT / 'index.html').read_text(encoding='utf-8')

    # 情境 1：reading-dusky.vercel.app 回傳 configured:false（重現 78bb699 Preview 缺環境變數）
    ctx1 = b.new_context()
    p1 = ctx1.new_page()
    err1 = []
    p1.on('pageerror', lambda e: err1.append(str(e)))
    post_calls = []

    def h1(route):
        req = route.request
        if req.url.endswith('/api/ask'):
            if req.method == 'GET':
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({
                    'app': '睇書記錄', 'configured': False, 'maxImages': 3,
                    'providers': [], 'model': 'gemini-4-hydrogen', 'modelName': 'Gemini 4 Hydrogen',
                    'thinkingLevel': 'medium', 'digestThinkingLevel': 'medium',
                    'maxOutputTokens': 65536, 'region': 'iad1', 'maxDuration': 180,
                    'serverTimeoutMs': 165000, 'totalBudgetMs': 175000, 'fetchTimeoutMs': 180000,
                    'digestBatchSize': 4, 'digestGapMs': 15000
                }))
            post_calls.append(json.loads(req.post_data or '{}'))
            return route.fulfill(status=503, content_type='application/json', body=json.dumps({
                'error': 'not_configured', 'model': 'gemini-4-hydrogen', 'thinkingLevel': 'medium', 'status': 503, 'elapsedMs': 18
            }))
        return route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html_text)

    p1.route('https://reading-dusky.vercel.app/**', h1)
    p1.goto('https://reading-dusky.vercel.app/')
    p1.wait_for_selector('#notice:not([hidden])')
    where1 = p1.inner_text('#whereAmI')
    notice1 = p1.inner_text('#notice')
    st1 = p1.inner_text('#apiStatus')
    check('網頁版' in where1 and 'GitHub 版' not in where1 and p1.is_visible('#askBtn') and p1.is_hidden('#copyBtn'), 'Vercel 網域 configured:false 時仍鎖定網頁版，不退回 GitHub 版或複製模式')
    check('Vercel API 連線異常' in notice1 and 'gemini-4-hydrogen (medium)' in notice1 and 'HTTP：200' in notice1 and '耗時：' in notice1, 'configured:false 時於頂部橫幅如實顯示模型、思考檔位、HTTP 狀態與耗時')
    check('金鑰或設定錯誤' in st1 and 'gemini-4-hydrogen (medium)' in st1 and 'HTTP：200' in st1 and '耗時：' in st1, 'configured:false 時底部狀態列同步顯示真實錯誤與狀態')

    # 手動拆書分析與手動視覺筆記皆維持直連 API 並顯示真實錯誤，絕不變「複製提問文字」
    p1.fill('#pass', 'secret')
    p1.check('#modeB')
    p1.fill('#screenBook', '測試之書')
    p1.click('#askBtn')
    p1.wait_for_function("document.getElementById('say').textContent.includes('HTTP：503')")
    check(len(post_calls) == 1 and p1.is_hidden('#copyBtn') and '金鑰或設定錯誤' in p1.inner_text('#say'), 'Vercel 網域篩書直連 /api/ask 並回報 HTTP 503，不切回複製模式')

    p1.click('#saveOnlyBtn')
    p1.wait_for_selector('#dgCard:not([hidden])')
    check(p1.is_visible('#dgAllBtn'), 'Vercel 網域視覺筆記仍顯示「一鍵生成全部十種」直連按鈕')
    p1.click('.dg-slide[data-kind=visualnotes] button:has-text("生成")')
    p1.wait_for_selector('.dg-slide[data-kind=visualnotes] .dg-err')
    dg_err = p1.inner_text('.dg-slide[data-kind=visualnotes] .dg-err')
    check(len(post_calls) == 2 and post_calls[-1].get('light') is True and 'HTTP：503' in dg_err and p1.locator('.dg-panel textarea[aria-label="整理答覆"]').count() == 0, 'Vercel 網域手動視覺筆記直連 /api/ask 並顯示真實 503 錯誤，不退回貼上答覆')
    check(not err1, 'Vercel configured:false 情境無 JS 錯誤')
    ctx1.close()

    # 情境 2：*.vercel.app Preview 網域 GET /api/ask 回傳 HTTP 503（無 JSON 思考檔位）
    ctx2 = b.new_context()
    p2 = ctx2.new_page()
    err2 = []
    p2.on('pageerror', lambda e: err2.append(str(e)))

    def h2(route):
        if route.request.url.endswith('/api/ask'):
            return route.fulfill(status=503, content_type='text/plain', body='Service Unavailable')
        return route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html_text)

    p2.route('https://reading-git-preview-test.vercel.app/**', h2)
    p2.goto('https://reading-git-preview-test.vercel.app/')
    p2.wait_for_selector('#notice:not([hidden])')
    where2 = p2.inner_text('#whereAmI')
    notice2 = p2.inner_text('#notice')
    st2 = p2.inner_text('#apiStatus')
    check('網頁版' in where2 and 'GitHub 版' not in where2 and p2.is_visible('#askBtn') and p2.is_hidden('#copyBtn'), 'Preview (*.vercel.app) 探測 503 時仍強制鎖定網頁版，不靜默降級')
    check('HTTP：503' in notice2 and 'HTTP：503' in st2 and '(low)' not in (where2 + notice2 + st2) and '(medium)' not in (where2 + notice2 + st2), '後端未回傳思考檔位時嚴格不寫死 (low) 或 (medium)')
    check(not err2, 'Preview 503 情境無 JS 錯誤')
    ctx2.close()

    # 情境 3：GET /api/ask 網路中斷後，後續 POST /api/ask 成功自動恢復並帶入真實思考檔位
    ctx3 = b.new_context()
    p3 = ctx3.new_page()
    err3 = []
    p3.on('pageerror', lambda e: err3.append(str(e)))

    def h3(route):
        req = route.request
        if req.url.endswith('/api/ask'):
            if req.method == 'GET':
                return route.abort('failed')
            ans = (
                '測試之書｜測試作者｜辨識把握度：高\n'
                '【區塊 1：原書視角】\n作者思維：測試。\n書中重點：重點一。\n6 個核心概念：\n1. 概念一\n2. 概念二\n3. 概念三\n4. 概念四\n5. 概念五\n6. 概念六\n'
                '【區塊 2：以我角度】\n1. Entry Filter：讀。\n2. Comprehension：懂。\n3. Deconstruction：拆。\n4. Reconstruction：組。\n5. Validation Loop：驗。\n'
                '【區塊 3：蘇格拉底式提問】\n1. 問題一？\n2. 問題二？'
            )
            body = '\n'.join([
                json.dumps({'status': 'thinking', 'model': 'gemini-4-hydrogen', 'thinkingLevel': 'medium'}),
                json.dumps({'t': ans}),
                json.dumps({'done': True, 'provider': 'gemini', 'model': 'gemini-4-hydrogen-20261112', 'requestedModel': 'gemini-4-hydrogen', 'thinkingLevel': 'medium', 'status': 200, 'elapsedMs': 420, 'retrieval': 'user_text', 'truncated': False})
            ]) + '\n'
            return route.fulfill(status=200, content_type='application/x-ndjson', body=body)
        return route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html_text)

    p3.route('https://reading-dusky.vercel.app/**', h3)
    p3.goto('https://reading-dusky.vercel.app/')
    p3.wait_for_selector('#notice:not([hidden])')
    check('網頁版' in p3.inner_text('#whereAmI') and 'GitHub 版' not in p3.inner_text('#whereAmI') and 'HTTP：無回應' in p3.inner_text('#apiStatus'), 'Vercel GET 網路中斷時鎖定網頁版並回報 HTTP：無回應')
    p3.fill('#pass', 'secret')
    p3.check('#modeB')
    p3.fill('#screenBook', '測試之書')
    p3.click('#askBtn')
    p3.wait_for_function("document.getElementById('records').textContent.includes('答覆來源：Gemini · gemini-4-hydrogen-20261112 (medium) · HTTP 200')")
    check(p3.is_hidden('#notice') and 'gemini-4-hydrogen (medium)' in p3.inner_text('#whereAmI') and '上次請求成功' in p3.inner_text('#apiStatus'), '後續 POST 成功後自動恢復狀態，答覆來源與頁底同步實際 API 思考檔位 (medium)')
    check(not err3, 'Vercel 網路中斷後恢復情境無 JS 錯誤')
    ctx3.close()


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
                    'app': '睇書記錄', 'configured': True, 'maxImages': 3,
                    'providers': ['gemini'],
                    'model': 'gemini-4-hydrogen',
                    'modelName': 'Gemini 4 Hydrogen',
                    'thinkingLevel': 'medium', 'digestThinkingLevel': 'medium',
                    'allowedThinkingLevels': ['medium', 'low'],
                    'maxOutputTokens': 16384,
                    'region': 'iad1', 'maxDuration': 180, 'serverTimeoutMs': 165000, 'totalBudgetMs': 175000, 'fetchTimeoutMs': 120,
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
                self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
                self.end_headers()
                self.wfile.write(b'data: {"done":true}\n\n')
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
        st_ct = page.inner_text('#apiStatus')
        check('模型：gemini-4-hydrogen (medium)' in say_ct and 'HTTP：無回應' in say_ct and '首字耗時 (TTFT)：未產出首字' in say_ct and '總耗時：' in say_ct and '手動切換至「low（極速）」' in say_ct and page.is_checked('#thinkMedium'), '前端逾時顯示 TTFT／總耗時、提示可手動切 low，且絕不自動降檔')
        check('前端逾時' in st_ct and 'gemini-4-hydrogen (medium)' in st_ct and 'HTTP：無回應' in st_ct and '首字耗時 (TTFT)：未產出首字' in st_ct and '總耗時：' in st_ct, '底部狀態列如實同步前端逾時之模型 (medium)、HTTP：無回應、TTFT 與總耗時')
        ctx.close()
    finally:
        slow.shutdown()
        slow.server_close()


def api_check():
    """api/ask.js：用假 Stage 1 檢索與假 Gemini SSE 伺服器測試，不花額度。"""
    r = subprocess.run(['node', 'tests/api_check.mjs'], cwd=ROOT, capture_output=True, text=True, timeout=60)
    if r.returncode:
        check(False, 'api/ask.js 可執行：' + r.stderr[-600:])
        return
    o = json.loads(r.stdout)
    check(o['unconfiguredOnlyLegacyGet'] is False and o['unconfiguredOnlyLegacyPost'] == 503 and o['unconfiguredGet'] is False and o['unconfiguredPost'] == 503, 'API：只有舊引擎 Key 或缺 GEMINI_API_KEY 時拒絕')
    cfg = o['cfg']
    check(cfg['configured'] is True and cfg['providers'] == ['gemini'] and cfg['model'] == 'gemini-4-hydrogen' and cfg['thinkingLevel'] == 'medium' and cfg['digestThinkingLevel'] == 'medium' and cfg['allowedThinkingLevels'] == ['medium', 'low'] and cfg['maxOutputTokens'] == 16384 and cfg['region'] == 'iad1' and cfg['maxDuration'] == 180 and cfg['serverTimeoutMs'] == 165000 and cfg['totalBudgetMs'] == 175000 and cfg['fetchTimeoutMs'] == 180000 and cfg['digestBatchSize'] == 4 and cfg['digestGapMs'] == 15000 and cfg['maxImages'] == 3, 'API：GET 回報單一引擎 gemini-4-hydrogen、medium/low 檔位、16384 tokens、iad1、maxImages=3、180/165/175/180 秒對齊逾時')
    check(o['wrongPass'] == 401 and o['noPrompt'] == 400 and o['tooMany'] == 413 and o['badType'] == 400 and o['threeImages']['status'] == 200 and o['threeImages']['imgCount'] == 3, 'API：通行碼、無效提問、4 張超限被拒；3 張相片成功送出')
    check(o['chineseFlags'] is True and o['blockedModelLlmCalls'] == 0 and all(x['threw'] and x['http'] == 400 and x['error'] == 'model_not_allowed' for x in o['blockedModelChecks']), 'API：中國 AI、OpenRouter、NVIDIA、Mistral、Gemma、:free 全數攔截（0 次上游呼叫）')
    check(o['okStatus'] == 200 and o['okHeaders'] == {'contentType': 'text/event-stream; charset=utf-8', 'cacheControl': 'no-cache, no-transform', 'accelBuffering': 'no', 'tier': 'user_text', 'pool': 'gemini', 'provider': 'gemini', 'model': 'gemini-4-hydrogen', 'thinkingLevel': 'medium'}, 'API：SSE 串流標頭（text/event-stream、no-transform、x-accel-buffering: no）與 x-thinking-level: medium 正確')
    pr = o['primaryReq']
    check('/gemini/v1/models/gemini-4-hydrogen:streamGenerateContent' in pr['path'] and pr['hasApiKey'] is True and pr['thinkingConfig'] == {'thinkingLevel': 'MEDIUM'} and pr['maxOutputTokens'] == 16384 and pr['hasForbiddenParams'] is False and pr['hasImg'] is True, 'API：wire JSON 帶 thinkingLevel: MEDIUM、maxOutputTokens: 16384，無禁傳參數')
    st = o['streamTimings']
    check(st['tThinking'] < st['geminiHeadersSentAt'] and st['tChunk1'] < st['geminiChunk2SentAt'], 'API：立即回傳 SSE thinking 幀且零緩衝逐塊轉發正文')
    done = o['lines'][-1]
    body_text = ''.join(x.get('t', '') for x in o['lines'])
    check(done.get('done') is True and done.get('model') == 'gemini-4-hydrogen-20261112' and done.get('thinkingLevel') == 'medium' and done.get('status') == 200 and isinstance(done.get('ttftMs'), (int, float)) and isinstance(done.get('elapsedMs'), (int, float)) and '[未驗證—缺來源]' in body_text, 'API：回傳 Gemini 真實 modelVersion、thinkingLevel、status 200、ttftMs 與 elapsedMs')
    check(o['thinkingEnvNoSilentDowngrade']['getLevel'] == 'medium' and o['thinkingEnvNoSilentDowngrade']['wireLevel'] == 'MEDIUM' and o['thinkingEnvNoSilentDowngrade']['doneLevel'] == 'medium' and o['thinkingManualLow']['wireLevel'] == 'LOW' and o['thinkingManualLow']['doneLevel'] == 'low' and o['thinkingMinimalFallback']['wireLevel'] == 'MEDIUM' and o['thinkingMinimalFallback']['doneLevel'] == 'medium', 'API：舊環境變數不靜默降檔；手動指定 low 切換 LOW；無效 minimal 安全退回 MEDIUM')
    check(o['lightReq']['thinkingLevel'] == 'MEDIUM' and o['lightReq']['maxOutputTokens'] == 16384 and o['lightReq']['done']['thinkingLevel'] == 'medium', 'API：light 視覺筆記同走 gemini-4-hydrogen (MEDIUM, 16384)')
    check(o['long']['truncated'] is True and o['blocked']['error'] == 'refused' and o['empty']['error'] == 'upstream', 'API：正確區分截短、拒答與空回覆')
    check(o['err429Rpm']['last']['error'] == 'rate_limited' and o['err429Rpm']['llmCalls'] == 1 and '[每分鐘上限]' in o['err429Rpm']['last']['detail'] and o['err429Rpd']['last']['error'] == 'rate_limited' and o['err429Rpd']['llmCalls'] == 1 and '[每日上限]' in o['err429Rpd']['last']['detail'], 'API：429 RPM／RPD 禁用 SDK 內部重試且附清晰提示')
    check(o['regionBlocked']['last']['error'] == 'region_blocked' and o['err401']['last']['error'] == 'server_key' and o['err404']['last']['error'] == 'model_unavailable', 'API：地區封鎖／401／404 狀態碼準確分類')
    check(o['timeout']['last']['error'] == 'server_timeout' and o['timeout']['last']['status'] == 504 and o['timeout']['last'].get('ttftMs') is None and isinstance(o['timeout']['last'].get('elapsedMs'), (int, float)) and 'This operation was aborted' not in str(o['timeout']['last'].get('detail', '')) and o['legacyCalls'] == 0, 'API：後端逾時回報 server_timeout 504、ttftMs=null 與總耗時，零呼叫 OpenRouter／Mistral／Groq')
    sc = o['shortCircuit']
    check(sc['tierHeader'] == 'short_circuit' and sc['llmCalls'] == 0 and all(k in sc['text'] for k in ['辨識把握度：低', '資訊不足／無法確認', '無法確認全書內容', '【區塊 1：原書視角】', '【區塊 2：以我角度】', '【區塊 3：蘇格拉底式提問】', '[未驗證—缺來源]']), 'API：零來源確定性短路不呼叫 LLM 並回傳三大區塊低把握度資訊不足拒答')
    check(o['userTextBranch']['tierHeader'] == 'user_text' and o['userTextBranch']['s1Calls'] == 0 and o['userTextBranch']['thinkingLevel'] == 'MEDIUM' and o['userTextBranch']['maxOutputTokens'] == 16384 and '[讀者貼入原文]' in o['userTextBranch']['sentPrompt'], 'API：分流 A 跳過網頁搜尋、鎖定 MEDIUM/16384 並標記 [讀者貼入原文]')
    check(o['urlJinaBranch']['tierHeader'] == 'url_jina' and len(o['urlJinaBranch']['jinaPaths']) == 1 and '[已檢索確認]' in o['urlJinaBranch']['sentPrompt'], 'API：分流 B 經 r.jina.ai 擷取正文並標記 [已檢索確認]')
    ec = o['evidenceCompression']
    check(ec['tierHeader'] == 'L0+L1(ddg+jina)' and 1000 < ec['packLength'] <= 3500 and ec['hasVerifiedTag'] and ec['hasRefusalRule'], 'API：Stage 1 證據包去重編號並硬截斷於 3,500 字元內')
    check(o['l0OnlyGate']['tierHeader'] == 'L0' and '僅命中 L0 公共書目底盤' in o['l0OnlyGate']['sentPrompt'], 'API：僅命中 L0 時強制硬拒答')
    check(o['ddgBlockedGraceful'].get('done') is True and o['serperPreferred'].get('retrieval') == 'L0+L1(serper+jina)' and o['l0RichSkipL1']['ddgCalls'] == 0, 'API：DDG 封鎖降級、SERPER 優先與 L0 充足跳過 L1')
    check(o['modeAImageSkip']['tierHeader'] == 'user_text' and o['modeAImageSkip']['s1Calls'] == 0, 'API：模式 A（內文頁圖片）嚴格跳過網頁搜尋')
    check(o['modeBDirectCover']['tierHeader'] == 'direct' and o['modeBDirectCover']['s1Calls'] == 0 and o['modeBDirectCover']['llmCalls'] == 1 and o['modeBDirectCover']['hasInlineImage'] is True and o['modeBDirectCover']['thinkingLevel'] == 'MEDIUM' and o['modeBDirectCover']['maxOutputTokens'] == 16384 and o['modeBDirectTextLow']['tierHeader'] == 'direct' and o['modeBDirectTextLow']['s1Calls'] == 0 and o['modeBDirectTextLow']['llmCalls'] == 1 and o['modeBDirectTextLow']['hasInlineImage'] is False and o['modeBDirectTextLow']['thinkingLevel'] == 'LOW' and o['modeBDirectTextLow']['maxOutputTokens'] == 16384 and o['modeBDirectTextLow']['done']['thinkingLevel'] == 'low', 'API：模式 B（附圖與純文字）嚴格零外部檢索、單次 1 呼叫 Gemini，支援預設 MEDIUM 與手動 LOW（16384）')

if __name__ == '__main__':
    main()
