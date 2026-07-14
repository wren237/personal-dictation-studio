# Personal Dictation Studio — updated version

This version is focused specifically on word and expression dictation:

- Main content types: **Word / Expression**
- Direct manual entry with separate text, pronunciation, meaning, and example fields
- File upload and automatic extraction
- Review and edit before saving
- Random practice, topic practice, similar-meaning practice, and source-based practice
- Mixed words and expressions in one dictation session
- Local browser storage and browser text-to-speech
- Recoverable practice sessions, completed-session history, and per-item learning statistics

## Start on macOS

1. Double-click `start.command`.
2. Open `http://127.0.0.1:8000` in your browser.
3. Keep the Terminal window open while using the tool.

If macOS blocks the file, right-click `start.command`, choose **Open**, and confirm once.

## Start on Windows

1. Double-click `start.bat`.
2. Open `http://127.0.0.1:8000` in your browser.

## Supported import formats

- `.txt`
- `.csv`
- `.json`
- `.docx`
- text-based `.pdf` (requires the optional `pypdf` package)
- `.xlsx`

Scanned PDFs do not contain selectable text. They need OCR before import.


## Optional PDF support

TXT, CSV, JSON, DOCX, and XLSX work with standard Python. To import text-based PDF files, run:

```bash
python3 -m pip install -r requirements.txt
```

## Browser-only fallback

Opening `index.html` directly still supports pasted text and TXT/CSV/JSON files. DOCX and XLSX extraction require the local server. PDF extraction also requires `pypdf`.

## How extraction works

The current version uses local, rule-based extraction. Each non-empty line is treated as one entry:

- exactly one English word becomes a Word;
- two or more words become an Expression;
- expressions are not split into component words;
- structured Word and Expression rows retain pronunciation, meaning, and example fields.

Structured rows marked as Sentence are ignored. Existing Sentence records already saved in localStorage are retained but hidden from the interface and practice.

## Data storage

Saved items remain under `personal-dictation-library-v2` in the browser's `localStorage`. Unfinished practice is stored under `personal-dictation-active-session-v1`, and the latest 100 completed sessions are stored under `personal-dictation-practice-history-v1`.

An unfinished session can be resumed after refresh, including the current typed answer and checked-answer feedback. Practice History can review or retry mistakes without duplicating Library items. Use **Export full backup** to download the Library, active session, practice history, and embedded per-item learning statistics together.

## Mistake Review schedule

Incorrect, skipped, and revealed answers are added to the Review Queue immediately using their existing Library IDs. Correct review answers advance through these intervals: 1 day, 3 days, 7 days, 14 days, and 30 days. Completing Stage 5 marks the item as mastered; a failed review resets it to Stage 0 and makes it due now.

The Practice page shows current review counts and can start a scheduled-review session. The Review Queue page groups due, upcoming, and mastered items and includes review analytics. Full backup restore merges by item and session ID, preserves records not present in the backup, and supplies safe defaults for older backups without review fields.

## How to Run

### Requirements

- Python 3
- A modern web browser

### Download the Project

You can download the project directly from GitHub:

1. Click **Code**.
2. Click **Download ZIP**.
3. Unzip the downloaded file.

Alternatively, clone the repository with Git:

```bash
git clone https://github.com/Wren237/personal-dictation-studio.git
cd personal-dictation-studio
```

### Install Dependencies

Open Terminal or Command Prompt inside the project folder and run:

```bash
pip3 install -r requirements.txt
```

On Windows, you may need to use:

```bash
pip install -r requirements.txt
```

### Start the Tool

Run:

```bash
python3 server.py
```

On Windows, use:

```bash
python server.py
```

When the server starts, you should see:

```text
Personal Dictation Studio is running at http://127.0.0.1:8000
```

Open the following address in your browser:

```text
http://127.0.0.1:8000
```

### Quick Start

- macOS: double-click `start.command`
- Windows: double-click `start.bat`

Keep the Terminal or Command Prompt window open while using the tool.

To stop the server, press:

```text
Control + C
```

### Local Data

Your imported materials, practice progress, history, analytics, and review schedule are stored locally in your browser.

To keep your data:

- continue using the same browser;
- continue opening the tool at `http://127.0.0.1:8000`;
- do not clear the browser's site data;
- export a backup regularly.

Your personal learning data is not uploaded to GitHub.