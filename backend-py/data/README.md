# 資料檔

## dict_concised.json.gz：教育部《國語辭典簡編本》

- 用途：國文出題查辭典（`services/moe_dict.py`）：字音、字形、改錯字、選擇題字形選項，都以國中標準為準。
- 來源：中華民國教育部《國語辭典簡編本》，[辭典公眾授權網](https://language.moe.gov.tw/001/Upload/Files/site_content/M0001/respub/dict_concised_download.html)「文字資料庫」，版本 2014_20260929（115-10-1 更新）。
- 授權：[創用CC 姓名標示－禁止改作 3.0 臺灣](https://creativecommons.org/licenses/by-nd/3.0/tw/)。只把 xlsx 轉成 JSON（換格式），內容沒有改。
- 更新：教育部出新版時，下載新的文字資料庫 zip、解壓縮，執行
  `python scripts/build_concised.py <xlsx 路徑>`，再 commit 新的 `dict_concised.json.gz`。
