# ======================================================================
# 檔案：backend-py/services/demo_story.py
# 這是什麼：期末 demo 用的「王老師示範劇本」。把訪客王老師（t01）和 5 位示範學生（s01–s05）的資料
#          整個重建成「像真的用了一個月」的樣子：每週課表、上過的課＋課堂回報、課後作業（有交卷、有錯題對話、
#          也有還沒寫的可以現場示範）、學生記下的「下堂課要問的」、段考成績、學費、家長訊息。
#   - 時間一律以「重設的那一刻」為準，所以任何一天重設，課表和訊息都會對齊當天。
#   - 只動王老師（t01）和 s01–s05 的資料；Google 登入的老師、題庫、教材庫都不會動。
#   - 誰會呼叫：
#       routers/demo.py：訪客王老師登入時（距上次重設超過 10 分鐘才重設），和「個人檔案」的「重設示範資料」按鈕
#       scripts/seed_demo_story.py：在終端機手動重設（本機或線上資料庫）
# ======================================================================
from datetime import datetime, timedelta, timezone

from models import (AssignmentEntity, AttemptEntity, AuditLogEntity, ClassEntity, ClassPrepEntity, ClassSessionEntity,
                    ExamScoreEntity, MessageEntity, PaymentEntity, StudentQuestionEntity, SubmissionEntity)
from mcp_servers import seed

TAIPEI = timezone(timedelta(hours=8))
T = "t01"
STUDENTS = ["s01", "s02", "s03", "s04", "s05"]
P = "demo-"
AUTO_RESET_AFTER = timedelta(minutes=10)  # 訪客登入時：距上次重設超過這麼久才自動重設（開好幾個分頁時不會互相洗掉）


def utc(dt: datetime) -> datetime:
    """有時區的時間 → 資料庫用的 UTC（不帶時區）"""
    return dt.astimezone(timezone.utc).replace(tzinfo=None)


def ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


# ---------------------------------------------------------------------------------------------
# 1. 每週課表：(代號, 學生, 科目, 星期幾 0=一, 時, 分, 分鐘, 上課方式, 地點, [過去 3 週…未來 2 週的主題])
# ---------------------------------------------------------------------------------------------
STREAMS = [
    ("m1", "s01", "數學", 0, 19, 0, 90, "online", "", ["2-3 分數的四則運算", "2-4 指數律", "3-1 代數式的化簡", "3-2 一元一次方程式", "3-3 一元一次方程式應用問題"]),
    ("c1", "s01", "國文", 5, 10, 0, 60, "online", "", ["L4 差不多先生傳", "L5 論語選", "段考國文總複習", "修辭與成語練習", "L6 課文精讀"]),
    ("c2", "s02", "國文", 2, 18, 0, 90, "offline", "新莊 王老師家教教室", ["論語選 第一課", "論語選 第二課", "文言文虛字整理", "差不多先生傳 寓意討論", "成語運用練習"]),
    ("m3a", "s03", "數學", 1, 20, 0, 90, "online", "", ["一元一次方程式 移項（補救）", "一元一次方程式 去括號", "二元一次方程式 代入消去法", "二元一次方程式 加減消去法", "二元一次方程式 應用題"]),
    ("m3b", "s03", "數學", 4, 20, 0, 60, "online", "", ["1-1 乘法公式", "1-2 多項式的加減", "1-3 多項式的乘除", "2-1 平方根與近似值", "2-2 根式的運算"]),
    ("g4", "s04", "社會", 3, 17, 0, 60, "online", "", ["臺灣的位置", "臺灣的地形", "等高線與地形判讀", "臺灣的氣候", "臺灣的水文"]),
    ("c4", "s04", "國文", 6, 15, 0, 60, "online", "", ["夏夜 修辭", "差不多先生傳", "論語選", "段考國文複習", "成語練習"]),
    ("m5", "s05", "數學", 4, 18, 30, 60, "online", "", ["一元一次方程式 應用題列式", "1-1 乘法公式", "1-2 多項式的運算", "2-1 平方根", "2-2 根式化簡"]),
    ("g5", "s05", "社會", 2, 20, 0, 60, "online", "", ["臺灣的地形", "臺灣的氣候 季風", "氣候圖判讀", "臺灣的水文", "臺灣的海岸"]),
]

# 上過的課的課堂回報素材（依學生）：(專心程度, 理解程度, 上次作業, 今天的狀況, 下次要做的)
REPORT_STYLE = {
    "s01": [("很專心", "大致理解", "有完成", "計算速度變快了，但正負號還是偶爾會看錯，提醒他寫完要檢查符號。", "回家把作業錯的題目重算一次，下堂課先小考 5 題。"),
            ("大致專心", "都聽懂了", "有完成", "通分已經很熟練，今天的題目幾乎都一次就對。", "星星助教的課後作業記得在期限內寫完。")],
    "s02": [("很專心", "都聽懂了", "有完成", "文言文翻譯很順，能自己說出句子的意思，進度超前。", "預習下一課，把不懂的字詞先圈起來。"),
            ("很專心", "都聽懂了", "有完成", "虛字「之、其、而」的用法整理得很清楚，筆記寫得很好。", "把今天整理的虛字表貼在書桌前，每天看一次。")],
    "s03": [("大致專心", "還需要加強", "部分完成", "移項變號還是會忘記，今天用「過橋要變號」的口訣練了 10 題，後面幾題有進步。", "星星助教的作業錯的題目要跟助教複習完；下堂課再練去括號。"),
            ("大致專心", "大致理解", "有完成", "去括號比上週穩定，代入消去法第一次接觸，步驟還要多練。", "每天寫 3 題方程式，寫完自己代回去驗算。")],
    "s04": [("很專心", "大致理解", "有完成", "地形區都記得，等高線的山谷、山脊還會搞混，今天用手掌比劃練習。", "把課本等高線圖再看一次，畫出 V 字形尖端的方向。"),
            ("很專心", "都聽懂了", "有完成", "修辭判斷進步很多，轉化和譬喻已經分得清楚。", "找 3 個生活中的轉化句子，下堂課分享。")],
    "s05": [("容易分心", "大致理解", "部分完成", "前半堂比較分心，改成每 15 分鐘做一次小練習後就跟得上了。應用題列式是主要卡關的地方。", "作業的應用題先圈出「誰比誰多」的關鍵句再列式。"),
            ("大致專心", "大致理解", "有完成", "今天比上次專心，季風的方向已經能自己畫出來。", "氣候圖判讀再練兩張，下堂課檢查。")],
}
STUDENT_NAMES = {"s01": "小明", "s02": "怡君", "s03": "大同", "s04": "雅婷", "s05": "志豪"}
PARENTS = {"s01": "林媽媽", "s02": "陳爸爸", "s03": "王媽媽", "s04": "張爸爸", "s05": "李媽媽"}
LINE_LINKED = {"s01", "s02", "s04"}  # 和 seed.py 一致：有綁 LINE 的家長才收得到課堂回報


def build_classes(now: datetime, today: datetime):
    """回傳 [(ClassEntity, 已經上過了沒, 主題索引)]"""
    week0 = today - timedelta(days=today.weekday())  # 這週一
    out = []
    for code, sid, subject, wd, h, mi, minutes, mode, loc, titles in STREAMS:
        for k, w in enumerate(range(-3, 2)):
            start = week0 + timedelta(weeks=w, days=wd, hours=h, minutes=mi)
            c = ClassEntity(id=f"{P}{code}-{start:%m%d}", teacher_id=T, student_id=sid, subject=subject, title=titles[k],
                            start_at=utc(start), end_at=utc(start + timedelta(minutes=minutes)), mode=mode,
                            location=loc or None, no_material=True, student_seen=True)
            out.append((c, start + timedelta(minutes=minutes) < now, k))
    return out


# ---------------------------------------------------------------------------------------------
# 2. 課後作業。questions 和老師端出的格式一樣：choice（answer＝選項索引）／fill（accept＝可接受的答案）
#    done: (第幾天前開放, 第幾天前截止, 學生的作答, 對話, 弄懂的題號, 是否完成)；open 的作業沒有交卷，留給現場示範
# ---------------------------------------------------------------------------------------------
def C(q, options, answer, point, explain):
    return {"type": "choice", "q": q, "options": options, "answer": answer, "accept": [], "point": point, "explain": explain}


def F(q, accept, point, explain):
    return {"type": "fill", "q": q, "options": [], "answer": -1, "accept": accept, "point": point, "explain": explain}


ASSIGNMENTS = [
    {
        "key": "s01-frac", "sid": "s01", "subject": "數學", "title": "分數的四則運算 課後練習", "focus": "負數乘法、通分",
        "file": "康軒測試｜數學1上 課本 2-3 分數的四則運算.pdf",
        "material": "分數的加減要先通分，再把分子相加減；分數的乘法分子乘分子、分母乘分母，能約分先約分；除以一個分數等於乘以它的倒數。正負號規則：同號相乘除得正，異號相乘除得負。",
        "questions": [
            C("計算 (−2/3) × (9/4) 的值是多少？", ["−3/2", "3/2", "−6/7", "−27/8"], 0, "負數乘法", "異號相乘得負；2/3 × 9/4 = 18/12 = 3/2，所以答案是 −3/2。"),
            F("計算 1/2 + 1/3 = ？（用最簡分數作答）", ["5/6"], "通分", "2 和 3 的最小公倍數是 6：3/6 + 2/6 = 5/6。"),
            C("計算 3/4 ÷ (−1/2) 的值是多少？", ["−3/8", "−3/2", "3/2", "−2/3"], 1, "分數除法", "除以 −1/2 等於乘以 −2：3/4 × (−2) = −3/2。"),
            F("計算 −5/6 − 1/4 = ？（用最簡分數作答）", ["−13/12", "-13/12"], "通分", "通分成 12：−10/12 − 3/12 = −13/12。"),
        ],
        "done": (6, 2, [("A", 1), "5/6", ("B", 1), "-6/10"],
                 [("tutor", "我們先看第 1 題：(−2/3) × (9/4)。一個負數乘一個正數，答案會是正的還是負的？"),
                  ("student", "負的嗎"),
                  ("tutor", "對！異號相乘得負。那數字的部分 2/3 × 9/4 約分以後是多少？"),
                  ("student", "18/12 約分是 3/2 所以是 -3/2"),
                  ("tutor", "完全正確！第 1 題你弄懂了。接下來看第 4 題：−5/6 − 1/4，分母不一樣的時候要先做什麼？"),
                  ("student", "通分"),
                  ("tutor", "沒錯！6 和 4 的最小公倍數是多少？"),
                  ("student", "12"),
                  ("tutor", "很好！−5/6 = −10/12，1/4 = 3/12，相減是多少？"),
                  ("student", "-13/12"),
                  ("tutor", "答對了！分母不同時不能分子加分子、分母加分母，要先通分。錯的兩題你都弄懂了，很棒！")],
                 [0, 3], True),
    },
    {
        "key": "s01-eq", "sid": "s01", "subject": "數學", "title": "一元一次方程式 課後練習", "focus": "移項、去括號",
        "file": "康軒測試｜數學1上 課本 3-2 一元一次方程式.pdf",
        "material": "只含一個未知數、而且未知數的次數是 1 的等式叫一元一次方程式。解方程式時，把一項從等號一邊移到另一邊要變號（移項）；有括號先用分配律去括號；有分母先兩邊同乘分母的公倍數。",
        "questions": [
            C("解方程式 3x + 5 = 20，x 等於多少？", ["3", "5", "15", "25/3"], 1, "移項", "3x = 20 − 5 = 15，所以 x = 5。"),
            C("下列哪一個是一元一次方程式？", ["x² + 1 = 5", "2x − 3 = 7", "x + y = 4", "3 + 4 = 7"], 1, "一元一次方程式的定義", "只有一個未知數 x，而且次數是 1 的是 2x − 3 = 7。"),
            F("解方程式 2(x − 1) = 8，x = ？", ["5", "x=5"], "去括號", "2x − 2 = 8，2x = 10，x = 5。"),
            F("解方程式 x/3 − 2 = 1，x = ？", ["9", "x=9"], "移項", "x/3 = 1 + 2 = 3，兩邊乘 3 得 x = 9。"),
        ],
        "open": (1, 4),
    },
    {
        "key": "s02-lunyu", "sid": "s02", "subject": "國文", "title": "論語選 課後練習", "focus": "字詞意義、文意理解",
        "file": "康軒測試｜國文1上 課本 L05 論語選.pdf",
        "material": "論語是孔子和弟子的言行紀錄。學而時習之，不亦說乎：學了之後按時溫習，不也很喜悅嗎（說，同「悅」）。三人行，必有我師焉：要隨時向別人學習。溫故而知新，可以為師矣。知之為知之，不知為不知，是知也。",
        "questions": [
            C("「學而時習之，不亦說乎」的「說」是什麼意思？", ["說話", "喜悅", "說服", "解說"], 1, "通同字", "「說」同「悅」，是喜悅的意思。"),
            C("「三人行，必有我師焉」說明的道理是什麼？", ["人多力量大", "要隨時向他人學習", "出門要結伴同行", "老師一定要比較年長"], 1, "文意理解", "幾個人同行，其中一定有值得我學習的人。"),
            F("「知之為知之，不知為不知，是＿＿也。」空格應填哪個字？", ["知"], "名句默寫", "是知也：這才是真正的智慧（知，同「智」）。"),
            C("「溫故而知新，可以為師矣」強調的學習方法是什麼？", ["多讀新的書", "複習學過的知識並得到新的體會", "遇到問題就問老師", "熬夜讀書"], 1, "文意理解", "溫習舊的知識而有新的領悟。"),
        ],
        "done": (5, 1, [("B", 1), ("B", 1), "知", ("B", 1)], [], [], True),
    },
    {
        "key": "s03-move", "sid": "s03", "subject": "數學", "title": "一元一次方程式 移項練習", "focus": "移項要變號、去括號",
        "file": "康軒測試｜數學1上 課本 3-2 一元一次方程式.pdf",
        "material": "移項：把一項從等號的一邊移到另一邊時，加變減、減變加，乘變除、除變乘。去括號：括號前面的數要乘進括號裡的每一項（分配律）。",
        "questions": [
            F("解方程式 x + 7 = 12，x = ？", ["5", "x=5"], "移項", "x = 12 − 7 = 5。"),
            F("解方程式 5x − 3 = 2x + 9，x = ？", ["4", "x=4"], "移項", "5x − 2x = 9 + 3，3x = 12，x = 4。"),
            F("解方程式 3(x − 2) = 9，x = ？", ["5", "x=5"], "去括號", "3x − 6 = 9，3x = 15，x = 5。"),
            C("由 2x + 6 = 14 得到 2x = 14 − 6，這一步是怎麼做的？", ["等號兩邊同加 6", "等號兩邊同減 6", "等號兩邊同乘 6", "等號兩邊同除以 6"], 1, "等量公理", "兩邊同減 6，就是把 +6 移到右邊變成 −6。"),
            C("方程式 4x = −12 的解是什麼？", ["x = 3", "x = −3", "x = −16", "x = −48"], 1, "移項", "兩邊同除以 4：x = −3。"),
        ],
        "done": (4, 1, ["5", "2", "11/3", ("B", 1), ("B", 1)],
                 [("tutor", "我們先看第 2 題：5x − 3 = 2x + 9。把含 x 的移到左邊、數字移到右邊，你會怎麼寫？"),
                  ("student", "5x-2x=9-3"),
                  ("tutor", "左邊對了！可是 −3 從左邊移到右邊，符號要怎麼變？"),
                  ("student", "變成+3"),
                  ("tutor", "對！所以是 3x = 9 + 3，x 等於多少？"),
                  ("student", "3x=12 x=4"),
                  ("tutor", "完全正確！移項要變號，這是你最常漏掉的地方。接下來看第 3 題：3(x − 2) = 9，括號前面的 3 要乘給誰？"),
                  ("student", "乘x"),
                  ("tutor", "只乘 x 嗎？括號裡還有 −2 喔，分配律要每一項都乘到。你再想想看？")],
                 [1], False),
    },
    {
        "key": "s03-sub", "sid": "s03", "subject": "數學", "title": "二元一次方程式 代入消去法", "focus": "代入消去法",
        "file": "康軒測試｜數學1下 二元一次聯立方程式.pdf",
        "material": "代入消去法：從一個式子把 y 用 x 表示（或把 x 用 y 表示），代入另一個式子，變成一元一次方程式求解，再代回去求另一個未知數。",
        "questions": [
            C("解聯立方程式 x + y = 5、x − y = 1，x 等於多少？", ["2", "3", "4", "5"], 1, "加減消去法", "兩式相加：2x = 6，x = 3（y = 2）。"),
            F("把 y = 2x 代入 x + y = 9，x = ？", ["3", "x=3"], "代入消去法", "x + 2x = 9，3x = 9，x = 3。"),
            C("聯立方程式 y = x + 1、2x + y = 7 的解是什麼？", ["x = 2，y = 3", "x = 3，y = 4", "x = 1，y = 2", "x = 2，y = 5"], 0, "代入消去法", "2x + (x + 1) = 7，3x = 6，x = 2，y = 3。"),
            F("解聯立方程式 2x + y = 10、y = 4，x = ？", ["3", "x=3"], "代入消去法", "2x + 4 = 10，2x = 6，x = 3。"),
        ],
        "open": (1, 3),
    },
    {
        "key": "s04-terrain", "sid": "s04", "subject": "社會", "title": "臺灣的地形 等高線判讀", "focus": "等高線判讀、地形區",
        "file": "康軒測試｜地理1上 課本 第3課 臺灣的地形.pdf",
        "material": "臺灣山地面積最廣，玉山是臺灣最高峰。等高線是把海拔相同的點連起來的線：等高線愈密，坡度愈陡；愈疏，坡度愈緩。等高線呈 V 字形、尖端指向高處的是山谷，尖端指向低處的是山脊。",
        "questions": [
            C("等高線愈密集，表示那裡的坡度怎麼樣？", ["愈平緩", "愈陡峭", "海拔愈高", "海拔愈低"], 1, "等高線判讀", "等高線愈密，代表短距離內高度變化大，坡度愈陡。"),
            C("臺灣面積最廣的地形是哪一種？", ["平原", "盆地", "山地", "臺地"], 2, "臺灣的地形區", "臺灣山地面積最廣。"),
            F("臺灣的最高峰是＿＿。", ["玉山", "玉山主峰"], "臺灣的地形區", "玉山主峰海拔約 3,952 公尺。"),
            C("等高線呈 V 字形，而且尖端指向高處，表示這裡是什麼地形？", ["山脊", "山谷", "山頂", "鞍部"], 1, "等高線判讀", "尖端指向高處是山谷；尖端指向低處才是山脊。"),
        ],
        "done": (5, 2, [("B", 1), ("A", 0), "玉山", ("A", 0)],
                 [("tutor", "我們先看第 4 題。V 字形的等高線，尖端指向高處，想像一下水會往哪裡流？"),
                  ("student", "往低的地方流"),
                  ("tutor", "對！水會沿著 V 字形往低處流，水流過的地方是山谷還是山脊？"),
                  ("student", "山谷！所以尖端指向高處是山谷"),
                  ("tutor", "完全正確！記法是：山谷的 V 尖端「指向上游的高處」。接下來看第 2 題：臺灣是一座多山的島，哪一種地形面積最廣？"),
                  ("student", "山地"),
                  ("tutor", "答對了！平原雖然住了最多人，但面積最廣的是山地。兩題都弄懂了，很棒！")],
                 [3, 1], True),
    },
    {
        "key": "s04-rhetoric", "sid": "s04", "subject": "國文", "title": "修辭判斷練習", "focus": "轉化、譬喻、誇飾",
        "file": "康軒測試｜國文1上 課本 L01 夏夜.pdf",
        "material": "譬喻：用另一件相似的事物來比方說明（像、好像、如）。轉化：把物當成人來寫（擬人），或把人當成物來寫。誇飾：故意誇大或縮小事實。",
        "questions": [
            C("「月亮害羞地躲進雲裡」使用了哪一種修辭？", ["譬喻", "轉化（擬人）", "誇飾", "排比"], 1, "轉化", "月亮不會害羞，把物當成人來寫，是轉化（擬人）。"),
            C("「她的笑聲像銀鈴一樣清脆」使用了哪一種修辭？", ["譬喻", "轉化", "設問", "類疊"], 0, "譬喻", "用「像」把笑聲比作銀鈴，是譬喻。"),
            C("「我等了一萬年，你才出現」使用了哪一種修辭？", ["誇飾", "譬喻", "轉化", "對偶"], 0, "誇飾", "故意誇大等待的時間，是誇飾。"),
            F("把物當作人來寫，讓它有人的動作或情感，這種修辭叫做＿＿。", ["轉化", "擬人", "擬人法", "轉化（擬人）"], "轉化", "這是轉化中的擬人。"),
        ],
        "open": (1, 5),
    },
    {
        "key": "s05-word", "sid": "s05", "subject": "數學", "title": "一元一次方程式 應用題列式", "focus": "應用題列式",
        "file": "康軒測試｜數學1上 課本 3-3 一元一次方程式應用問題.pdf",
        "material": "解應用題的步驟：1. 找出要求的量，設為 x；2. 找出題目裡的等量關係；3. 列出方程式；4. 解方程式；5. 檢查答案合不合理。",
        "questions": [
            F("某數的 3 倍加 4 等於 19，某數是多少？", ["5"], "應用題列式", "3x + 4 = 19，3x = 15，x = 5。"),
            C("小明買了 x 枝每枝 15 元的筆，付 100 元找回 25 元。下列哪一個方程式正確？", ["15x + 25 = 100", "15x − 25 = 100", "15 + x = 75", "100x − 15 = 25"], 0, "應用題列式", "花的錢加上找回的錢等於付的錢：15x + 25 = 100。"),
            F("哥哥比弟弟大 4 歲，兩人年齡加起來是 28 歲。弟弟幾歲？", ["12", "12歲"], "應用題列式", "設弟弟 x 歲：x + (x + 4) = 28，2x = 24，x = 12。"),
            F("長方形的長是寬的 2 倍，周長是 36 公分，寬是多少公分？", ["6", "6公分"], "應用題列式", "設寬 x：2(2x + x) = 36，6x = 36，x = 6。"),
        ],
        "done": (4, 1, ["5", ("B", 1), "16", "6"],
                 [("tutor", "我們來看第 2 題。小明付了 100 元，找回 25 元，那他買筆真正花了多少錢？"),
                  ("student", "75"),
                  ("tutor", "對！花的錢是 15x，所以 15x 加上找回的 25 元，會等於什麼？"),
                  ("student", "100 所以是15x+25=100"),
                  ("tutor", "完全正確！第 2 題弄懂了。接下來看第 3 題：題目問的是弟弟還是哥哥？"),
                  ("student", "好難喔可以等一下再寫嗎"),
                  ("tutor", "沒問題，休息一下也很好！這題只差最後一步：你算出來的 16 是哥哥的年齡喔，回來的時候再看一次題目問誰。")],
                 [1], False),
    },
    {
        "key": "s05-monsoon", "sid": "s05", "subject": "社會", "title": "臺灣的氣候 季風", "focus": "季風、降雨",
        "file": "康軒測試｜地理1上 課本 第4課 臺灣的氣候.pdf",
        "material": "臺灣冬季吹東北季風，迎風的北部、東北部（基隆、宜蘭）冬天多雨；夏季吹西南季風，帶來豐沛雨量。夏秋之際常有颱風，帶來強風豪雨。",
        "questions": [
            C("臺灣冬季盛行的是哪一種季風？", ["東北季風", "西南季風", "東南季風", "西北季風"], 0, "季風", "冬季吹東北季風。"),
            C("冬季時，臺灣哪些地區降雨比較多？", ["基隆、宜蘭等北部和東北部", "臺南、高雄等西南部", "澎湖", "臺中盆地"], 0, "季風與降雨", "東北季風迎風面的北部和東北部冬天多雨。"),
            F("夏季時，從海上吹向臺灣、帶來豐沛雨量的是＿＿季風。", ["西南", "西南季風"], "季風", "夏季吹西南季風。"),
            C("臺灣夏秋之際常帶來強風豪雨的天氣現象是什麼？", ["寒流", "梅雨", "颱風", "沙塵暴"], 2, "颱風", "夏秋之際的颱風會帶來強風豪雨。"),
        ],
        "open": (1, 4),
    },
]


def plans_for(questions):
    """每一題給星星助教的教學方式（remind 提醒重點／guide 引導方式／check 確認懂了）"""
    return [{"remind": f"這題考「{q['point']}」。",
             "guide": f"先請學生說出第一步怎麼做，不要直接給答案；卡住時再提示：{q['explain']}",
             "check": "請學生用自己的話說明為什麼這樣做，說得出理由才算懂。"} for q in questions]


def build_assignments(today: datetime):
    rows, subs, attempts = [], [], []
    for a in ASSIGNMENTS:
        aid = f"{P}a-{a['key']}"
        if "done" in a:
            start_d, end_d, given, chat, resolved, done = a["done"]
            start, end = today - timedelta(days=start_d, hours=-20), today - timedelta(days=end_d, hours=-23, minutes=-59)
        else:
            start_d, end_d = a["open"]
            start, end = today - timedelta(days=start_d, hours=-20), today + timedelta(days=end_d, hours=23, minutes=59)
        data = {"id": aid, "studentId": a["sid"], "studentName": STUDENT_NAMES[a["sid"]], "start": ms(start), "end": ms(end),
                "subject": a["subject"], "material": a["material"], "fileName": a["file"], "materialId": None,
                "focus": a["focus"], "title": a["title"], "questions": a["questions"], "plans": plans_for(a["questions"]),
                "publishedAt": ms(start - timedelta(hours=2))}
        rows.append(AssignmentEntity(id=aid, teacher_id=T, student_id=a["sid"], subject=a["subject"], title=a["title"],
                                     start_ms=ms(start), end_ms=ms(end), data=data,
                                     created_at=utc(start - timedelta(hours=2)), updated_at=utc(start - timedelta(hours=2))))
        if "done" not in a:
            continue
        results = []
        for q, g in zip(a["questions"], given):
            if q["type"] == "choice":
                idx = g[1]
                results.append({"given": f"{'ABCD'[idx]}. {q['options'][idx]}", "chosen": idx, "correct": idx == q["answer"]})
            else:
                norm = lambda s: str(s).replace(" ", "").replace("−", "-")  # noqa: E731
                results.append({"given": g, "correct": any(norm(x) == norm(g) for x in q["accept"])})
        score = sum(r["correct"] for r in results)
        submitted = start + timedelta(days=1, hours=0, minutes=40)
        finished = submitted + timedelta(minutes=25)
        sub = {"assignmentId": aid, "submittedAt": ms(submitted), "results": results, "score": score,
               "chat": [{"role": r, "text": t} for r, t in chat], "resolved": resolved, "done": done,
               "finishedAt": ms(finished) if done else None, "savedAt": ms(finished)}
        subs.append(SubmissionEntity(assignment_id=aid, student_id=a["sid"], data=sub, updated_at=utc(finished)))
        wrong = [q["point"] for q, r in zip(a["questions"], results) if not r["correct"]]
        attempts.append(AttemptEntity(student_id=a["sid"], subject=a["subject"], unit=a["title"],
                                      score=round(score * 100 / len(results)), wrong_topics=list(dict.fromkeys(wrong)),
                                      source="demo-story", taken_at=utc(submitted)))
    return rows, subs, attempts


# ---------------------------------------------------------------------------------------------
# 3. 學生在星星助教記下「下堂課要問的」：before＝最近一堂上過的課之前問的（老師已經看得到）；
#    after＝那堂課之後才問的（下一堂課前 24 小時才會出現在老師那邊）
# ---------------------------------------------------------------------------------------------
QUESTIONS = {
    "s01": (["老師，負數乘負數為什麼會變成正的？我還是不太懂原因。", "作業第 4 題通分我懂了，可是帶分數要怎麼換成假分數？"],
            ["x/3 − 2 = 1 這種有分數的方程式，可以先把分母消掉嗎？"]),
    "s02": (["「說」通「悅」這種通同字，段考會考默寫嗎？", "論語選要背到第幾則？"],
            ["「其」在文言文裡什麼時候是「他的」、什麼時候是語氣詞？"]),
    "s03": (["3(x−2) 那種括號題我還是會忘記乘後面的數字，可以再教一次嗎？", "移項的時候乘和除也要變號嗎？"],
            ["加減消去法什麼時候要先把式子乘一個數？"]),
    "s04": (["等高線 V 字形尖端指向高處到底是山谷還是山脊，我一直搞混。", "段考會考氣候圖嗎？"],
            ["轉化和譬喻的句子有時候看起來很像，要怎麼分？"]),
    "s05": (["應用題我都不知道要設什麼當 x。", "下次上課可以晚 10 分鐘開始嗎？補習班 7 點才下課。"],
            ["颱風和季風有什麼不一樣？"]),
}


def build_questions(classes, now: datetime):
    out = []
    for sid, (before, after) in QUESTIONS.items():
        past = sorted((c for c, held, _ in classes if held and c.student_id == sid), key=lambda c: c.start_at)
        if not past:
            continue
        last = past[-1].start_at.replace(tzinfo=timezone.utc)
        for n, text in enumerate(before):
            at = last - timedelta(days=2, hours=-n * 3)  # 上課兩天前陸續記下
            out.append(StudentQuestionEntity(id=f"{P}q-{sid}-b{n}", student_id=sid, teacher_id=T, text=text, created_at=utc(at)))
        for n, text in enumerate(after):
            at = min(last + timedelta(days=1, hours=n), now - timedelta(hours=1))
            out.append(StudentQuestionEntity(id=f"{P}q-{sid}-a{n}", student_id=sid, teacher_id=T, text=text, created_at=utc(at)))
    return out


# ---------------------------------------------------------------------------------------------
# 4. 上過的課：實際上課紀錄＋課堂回報（大部分已傳給家長）
# ---------------------------------------------------------------------------------------------
def build_sessions(classes):
    sessions, messages = [], []
    for c, held, k in classes:
        if not held:
            continue
        style = REPORT_STYLE[c.student_id][k % 2]
        focus, understanding, hw, note, nxt = style
        start = c.start_at + timedelta(minutes=2)
        end = c.end_at - timedelta(minutes=3)
        name, parent = STUDENT_NAMES[c.student_id], PARENTS[c.student_id]
        msg = (f"{parent}您好，今天和{name}上了「{c.title}」。專心程度：{focus}；理解程度：{understanding}。"
               f"{note}接下來：{nxt}謝謝！")
        sent = c.student_id in LINE_LINKED
        report = {"focus": focus, "understanding": understanding, "homework": hw, "planned": c.title, "actual": c.title,
                  "note": note, "next": nxt, "message": msg, "savedAt": (end + timedelta(minutes=5)).isoformat() + "Z"}
        if sent:
            report["sentAt"] = (end + timedelta(minutes=8)).isoformat() + "Z"
            messages.append(MessageEntity(teacher_id=T, student_id=c.student_id, kind="message", text=msg,
                                          channel="LINE(mock)", sent_at=end + timedelta(minutes=8)))
        sessions.append(ClassSessionEntity(id=f"{P}s-{c.id[len(P):]}", class_id=c.id, teacher_id=T, student_id=c.student_id,
                                           started_at=start, ended_at=end, note=note, report=report))
    return sessions, messages


# 家長從 LINE 傳來的訊息（老師還沒讀，畫面會出現「新訊息」）
PARENT_MESSAGES = [
    ("s01", 1, "老師好，小明說分數的作業錯的題目都跟星星助教弄懂了，謝謝老師！這週上課可以再幫他加強一元一次方程式嗎？"),
    ("s04", 2, "老師您好，雅婷下週三學校段考，想請老師週四的課幫她複習社會的氣候和水文，謝謝。"),
]

# 其他學生的段考成績（林小明的在 seed.py）：(學生, 科目, 第一次, 第二次)
EXAMS = [("s02", "國文", 88, 93), ("s03", "數學", 48, 61), ("s04", "社會", 72, 80), ("s04", "國文", 79, 84),
         ("s05", "數學", 58, 64), ("s05", "社會", 66, 71)]
GRADE = {"s02": "國一", "s03": "國二", "s04": "國一", "s05": "國二"}


def build_exams(today: datetime):
    out = [ExamScoreEntity(student_id="s01", teacher_id=t, exam_type=typ, exam_name=name, subject=sub, score=sc,
                           full_score=full, exam_date=(today - timedelta(days=d)).date().isoformat())
           for t, typ, name, sub, sc, full, d in seed.EXAM_SCORES]
    for sid, subject, first, second in EXAMS:
        g = GRADE[sid]
        for name, score, days in ((f"{g}上 第一次段考", first, 70), (f"{g}上 第二次段考", second, 21)):
            out.append(ExamScoreEntity(student_id=sid, teacher_id=T, exam_type="段考", exam_name=name, subject=subject,
                                       score=score, full_score=100, exam_date=(today - timedelta(days=days)).date().isoformat()))
    return out


# ---------------------------------------------------------------------------------------------
# 重設：先把王老師和示範學生的資料清掉，再照劇本重建
# ---------------------------------------------------------------------------------------------
def wipe(db) -> dict:
    """清掉王老師（t01）的課表、上課紀錄、作業、交卷、學生提問、家長訊息，和 s01–s05 的作業成績、段考成績。
    題庫、教材庫、其他老師的資料都不動。"""
    n = {}
    aids = [a for (a,) in db.query(AssignmentEntity.id).filter(AssignmentEntity.teacher_id == T)]
    n["submissions"] = (db.query(SubmissionEntity).filter(SubmissionEntity.assignment_id.in_(aids))
                        .delete(synchronize_session=False)) if aids else 0
    for model in (AssignmentEntity, ClassSessionEntity, StudentQuestionEntity, ClassPrepEntity, ClassEntity):
        n[model.__tablename__] = db.query(model).filter(model.teacher_id == T).delete(synchronize_session=False)
    n["parent_messages"] = (db.query(MessageEntity).filter(MessageEntity.teacher_id == T, MessageEntity.student_id.in_(STUDENTS))
                            .delete(synchronize_session=False))
    n["attempts"] = db.query(AttemptEntity).filter(AttemptEntity.student_id.in_(STUDENTS)).delete(synchronize_session=False)
    n["exam_scores"] = db.query(ExamScoreEntity).filter(ExamScoreEntity.student_id.in_(STUDENTS)).delete(synchronize_session=False)
    return n


def reset(db, now: datetime | None = None) -> dict:
    """把王老師的示範資料重建成劇本的樣子（時間以 now 為準）。會 commit。回傳各項的數量。"""
    now = now or datetime.now(timezone.utc)
    today = now.astimezone(TAIPEI).replace(hour=0, minute=0, second=0, microsecond=0)
    wipe(db)
    db.flush()
    classes = build_classes(now, today)
    db.add_all(c for c, _, _ in classes)
    db.flush()
    sessions, report_msgs = build_sessions(classes)
    assignments, subs, attempts = build_assignments(today)
    questions = build_questions(classes, now)
    # seed.py 原本的示範資料（作業成績、傳給家長的訊息）也照今天重新排日期
    seed_attempts = [AttemptEntity(student_id=s, subject=sub, unit=u, score=sc, wrong_topics=w, source="demo",
                                   taken_at=utc(today - timedelta(days=d, hours=-19))) for s, d, sub, u, sc, w in seed.ATTEMPTS]
    seed_msgs = [MessageEntity(teacher_id=T, student_id=s, kind=k, text=t, sent_at=utc(today - timedelta(days=d, hours=-21)))
                 for d, s, k, t in seed.MESSAGES]
    parent_msgs = [MessageEntity(teacher_id=T, student_id=sid, kind="message", text=t, channel="LINE",
                                 sent_at=utc(now - timedelta(hours=h * 5)), from_parent=True, read_at=None)
                   for sid, h, t in PARENT_MESSAGES]
    exams = build_exams(today)
    for group in (sessions, report_msgs, assignments, subs, attempts, questions, seed_attempts, seed_msgs, parent_msgs, exams):
        db.add_all(group)
    # 學費：照 seed.py 的劇本，到期日和提醒時間跟著今天
    month = (today.replace(day=1) + timedelta(days=32)).strftime("%Y-%m")
    for pid, sid, amt, due, paid, reminded in seed.PAYMENTS:
        p = db.get(PaymentEntity, pid) or PaymentEntity(id=pid)
        p.teacher_id, p.student_id, p.month, p.amount = T, sid, month, amt
        p.due_at = utc(today + timedelta(days=due, hours=23, minutes=59))
        p.status = "paid" if paid else "unpaid"
        p.reminded_at = utc(today - timedelta(days=reminded, hours=-10)) if reminded else None
        db.add(p)
    summary = {"classes": len(classes), "held": len(sessions), "assignments": len(assignments), "submissions": len(subs),
               "questions": len(questions), "parent_messages": len(parent_msgs), "exam_scores": len(exams)}
    db.add(AuditLogEntity(at=utc(now), server="demo", tool="reset_demo_story", actor_role="teacher", actor_id=T, ok=True,
                          detail=str(summary)))
    db.commit()
    return summary


def last_reset(db) -> datetime | None:
    """上次重設的時間（UTC，不帶時區）；沒重設過回傳 None"""
    row = (db.query(AuditLogEntity.at).filter(AuditLogEntity.server == "demo", AuditLogEntity.tool == "reset_demo_story")
           .order_by(AuditLogEntity.at.desc()).first())
    return row[0] if row else None
