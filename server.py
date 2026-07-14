from __future__ import annotations

import csv
import io
import json
import mimetypes
import re
import zipfile
from email.parser import BytesParser
from email.policy import default as email_policy
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from xml.etree import ElementTree as ET

BASE_DIR = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = 8000


def normalize_header(value: str) -> str:
    return value.strip().lower().replace("_", "").replace(" ", "")


def is_structured_material_header(values: list[str]) -> bool:
    headers = {normalize_header(value) for value in values}
    meaning_headers = {"meaning", "simplemeaning", "meaningen", "definition"}
    example_headers = {"example", "examplesentence", "contextsentence"}
    return "text" in headers and bool(headers & meaning_headers) and bool(headers & example_headers)

def clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\t ]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def read_txt(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def read_docx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        xml = archive.read("word/document.xml")
    root = ET.fromstring(xml)
    namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    lines: list[str] = []
    for paragraph in root.findall(".//w:p", namespace):
        parts = [node.text or "" for node in paragraph.findall(".//w:t", namespace)]
        line = "".join(parts).strip()
        if line:
            lines.append(line)
    return "\n".join(lines)


def column_index(cell_reference: str) -> int:
    letters = "".join(ch for ch in cell_reference if ch.isalpha()).upper()
    value = 0
    for letter in letters:
        value = value * 26 + ord(letter) - 64
    return max(value - 1, 0)


def read_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    try:
        xml = archive.read("xl/sharedStrings.xml")
    except KeyError:
        return []
    root = ET.fromstring(xml)
    ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    strings = []
    for item in root.findall("x:si", ns):
        strings.append("".join(node.text or "" for node in item.findall(".//x:t", ns)))
    return strings


def workbook_sheets(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    """Return worksheet display names and their archive paths in workbook order."""
    try:
        workbook_root = ET.fromstring(archive.read("xl/workbook.xml"))
        relationships_root = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    except KeyError:
        paths = sorted(
            name for name in archive.namelist()
            if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name)
        )
        return [(Path(path).stem, path) for path in paths]

    relationship_targets = {
        relationship.attrib.get("Id", ""): relationship.attrib.get("Target", "")
        for relationship in relationships_root
        if relationship.attrib.get("Type", "").endswith("/worksheet")
    }
    sheet_namespace = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    relationship_id = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
    sheets: list[tuple[str, str]] = []
    for sheet in workbook_root.findall(".//x:sheet", sheet_namespace):
        sheet_name = sheet.attrib.get("name", "")
        target = relationship_targets.get(sheet.attrib.get(relationship_id, ""), "").lstrip("/")
        if target and not target.startswith("xl/"):
            target = f"xl/{target}"
        if sheet_name.strip() and target in archive.namelist():
            sheets.append((sheet_name, target))
    return sheets


def read_xlsx(data: bytes) -> str:
    lines: list[str] = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        shared = read_shared_strings(archive)
        sheet_names = sorted(name for name in archive.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", name))
        ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        for sheet_name in sheet_names:
            root = ET.fromstring(archive.read(sheet_name))
            for row in root.findall(".//x:row", ns):
                cells: dict[int, str] = {}
                for cell in row.findall("x:c", ns):
                    reference = cell.attrib.get("r", "A1")
                    cell_type = cell.attrib.get("t")
                    value_node = cell.find("x:v", ns)
                    inline_node = cell.find("x:is", ns)
                    value = ""
                    if cell_type == "inlineStr" and inline_node is not None:
                        value = "".join(node.text or "" for node in inline_node.findall(".//x:t", ns))
                    elif value_node is not None:
                        raw = value_node.text or ""
                        if cell_type == "s" and raw.isdigit() and int(raw) < len(shared):
                            value = shared[int(raw)]
                        else:
                            value = raw
                    if value.strip():
                        cells[column_index(reference)] = value.strip()
                if cells:
                    ordered = [cells[index] for index in sorted(cells)]
                    lines.append(" | ".join(ordered))
    return "\n".join(lines)


def read_xlsx_file(data: bytes) -> tuple[str, list[dict[str, Any]] | None]:
    all_text_lines: list[str] = []
    all_records: list[dict[str, Any]] = []
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        shared = read_shared_strings(archive)
        sheets = workbook_sheets(archive)
        sheet_names = [sheet_name for sheet_name, _sheet_path in sheets]
        print("SHEETS FOUND:", sheet_names)
        ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
        for sheet_name, sheet_path in sheets:
            print("READING SHEET:", sheet_name)
            root = ET.fromstring(archive.read(sheet_path))
            sheet_rows: list[list[str]] = []
            for row in root.findall(".//x:row", ns):
                cells: dict[int, str] = {}
                for cell in row.findall("x:c", ns):
                    reference = cell.attrib.get("r", "A1")
                    cell_type = cell.attrib.get("t")
                    value_node = cell.find("x:v", ns)
                    inline_node = cell.find("x:is", ns)
                    value = ""
                    if cell_type == "inlineStr" and inline_node is not None:
                        value = "".join(node.text or "" for node in inline_node.findall(".//x:t", ns))
                    elif value_node is not None:
                        raw = value_node.text or ""
                        if cell_type == "s" and raw.isdigit() and int(raw) < len(shared):
                            value = shared[int(raw)]
                        else:
                            value = raw
                    cells[column_index(reference)] = value.strip()
                if not cells:
                    continue
                max_index = max(cells)
                ordered = [cells.get(index, "") for index in range(max_index + 1)]
                if not any(value.strip() for value in ordered):
                    continue
                sheet_rows.append(ordered)
                all_text_lines.append(" | ".join(value for value in ordered if value))

            sheet_records: list[dict[str, Any]] = []
            if sheet_rows:
                headers = sheet_rows[0]
                if is_structured_material_header(headers):
                    text_index = next(
                        index for index, header in enumerate(headers)
                        if normalize_header(header) == "text"
                    )
                    for data_row in sheet_rows[1:]:
                        text_value = data_row[text_index] if text_index < len(data_row) else ""
                        if not text_value.strip():
                            continue
                        record = {
                            headers[index]: data_row[index] if index < len(data_row) else ""
                            for index in range(len(headers)) if headers[index]
                        }
                        record["__sheet_name"] = sheet_name
                        sheet_records.append(record)

            print("ROWS FROM SHEET:", sheet_name, len(sheet_records))
            all_records.extend(sheet_records)

    print("TOTAL XLSX ROWS:", len(all_records))
    return "\n".join(all_text_lines), all_records or None


def read_pdf(data: bytes) -> str:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise RuntimeError("PDF extraction needs the optional pypdf package. Run: python3 -m pip install pypdf") from exc
    reader = PdfReader(io.BytesIO(data))
    return "\n".join((page.extract_text() or "") for page in reader.pages)


def read_csv_file(data: bytes) -> tuple[str, list[dict[str, Any]] | None]:
    text = read_txt(data)
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample)
    except csv.Error:
        dialect = csv.excel
    rows = list(csv.reader(io.StringIO(text), dialect))
    if not rows:
        return text, None
    headers = [h.strip() for h in rows[0]]
    if is_structured_material_header(headers):
        records = []
        for row in rows[1:]:
            records.append({headers[i]: row[i] if i < len(row) else "" for i in range(len(headers))})
        return text, records
    return "\n".join(" | ".join(row) for row in rows), None


def read_json_file(data: bytes) -> tuple[str, list[Any] | None]:
    parsed = json.loads(read_txt(data))
    rows = None
    if isinstance(parsed, list):
        rows = parsed
    elif isinstance(parsed, dict):
        rows = parsed.get("items") or parsed.get("data")
    if isinstance(rows, list):
        return "", rows
    return json.dumps(parsed, ensure_ascii=False, indent=2), None


IPA_AT_END_RE = re.compile(r"^(.*?)\s+(\/[^\/\n]+\/)\s*$")


def split_text_and_pronunciation(value: str) -> tuple[str, str]:
    raw = re.sub(r"\s+", " ", str(value or "")).strip()
    match = IPA_AT_END_RE.match(raw)
    if match:
        return match.group(1).strip(), match.group(2).strip()
    return raw, ""


def infer_type(text: str) -> str:
    words = re.findall(r"[A-Za-z]+(?:['’-][A-Za-z]+)*", text)
    return "Word" if len(words) <= 1 else "Expression"


def classify_item(text: str, main_type: str, source: str) -> dict[str, Any]:
    text = re.sub(r"\s+", " ", text).strip(" \t|-•")
    return {
        "text": text,
        "mainType": main_type,
        "pronunciation": "",
        "meaning": "",
        "example": "",
        "source": source,
    }


def normalize_structured_row(row: Any, source: str) -> dict[str, Any] | None:
    if isinstance(row, str):
        cleaned_text, pronunciation = split_text_and_pronunciation(row)
        if not cleaned_text:
            return None
        item = classify_item(cleaned_text, infer_type(cleaned_text), source)
        item["pronunciation"] = pronunciation
        return item
    if not isinstance(row, dict):
        return None
    lower = {str(key).lower().replace("_", "").replace(" ", ""): value for key, value in row.items()}
    raw_text = lower.get("text") or lower.get("term") or lower.get("word") or lower.get("phrase") or lower.get("expression") or lower.get("sentence")
    if not raw_text:
        return None
    cleaned_text, pronunciation = split_text_and_pronunciation(raw_text)
    sheet_name = str(lower.get("sheetname") or "").strip().lower()
    if sheet_name in {"word", "words"}:
        main_type = "Word"
    elif sheet_name in {"expression", "expressions"}:
        main_type = "Expression"
    else:
        main_type = infer_type(cleaned_text)
    if not pronunciation:
        pronunciation = str(lower.get("pronunciation") or lower.get("ipa") or lower.get("phonetic") or "")
    item = classify_item(cleaned_text, main_type, source)
    item.update({
        "pronunciation": pronunciation,
        "meaning": str(lower.get("meaning") or lower.get("simplemeaning") or lower.get("meaningen") or lower.get("definition") or lower.get("notes") or ""),
        "example": str(lower.get("example") or lower.get("examplesentence") or lower.get("contextsentence") or ""),
    })
    return item


def text_segments(text: str) -> list[str]:
    """Return one mutually exclusive entry for each non-empty line."""
    segments: list[str] = []
    for raw_line in text.splitlines():
        line = re.sub(r"^[\s\-•*]+", "", raw_line).strip()
        line = re.sub(r"^\d+[.)]\s*", "", line).strip()
        if not line:
            continue
        segments.append(re.sub(r"\s+", " ", line).strip())
    return segments


def dedupe(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result = []
    seen = set()
    for item in items:
        normalized = re.sub(r"[^a-z0-9' ]", " ", item["text"].lower())
        normalized = re.sub(r"\s+", " ", normalized).strip()
        key = (item["mainType"], normalized)
        if not normalized or key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def extract_items(text: str, source: str, words: bool, expressions: bool) -> list[dict[str, Any]]:
    text = clean_text(text)
    segments = text_segments(text)
    enabled_types = {
        "Word": words,
        "Expression": expressions,
    }
    items: list[dict[str, Any]] = []
    for segment in segments:
        main_type = infer_type(segment)
        if enabled_types[main_type]:
            items.append(classify_item(segment, main_type, source))
    return dedupe(items)


def field_bool(fields: dict[str, str], name: str, default: bool = True) -> bool:
    value = fields.get(name)
    if value is None:
        return default
    return str(value).lower() == "true"


def parse_multipart(content_type: str, body: bytes) -> tuple[dict[str, str], dict[str, tuple[str, bytes]]]:
    envelope = (
        f"Content-Type: {content_type}\r\n"
        "MIME-Version: 1.0\r\n\r\n"
    ).encode("utf-8") + body
    message = BytesParser(policy=email_policy).parsebytes(envelope)
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, bytes]] = {}
    if not message.is_multipart():
        return fields, files
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not name:
            continue
        payload = part.get_payload(decode=True) or b""
        filename = part.get_filename()
        if filename:
            files[name] = (Path(filename).name, payload)
        else:
            charset = part.get_content_charset() or "utf-8"
            fields[name] = payload.decode(charset, errors="replace")
    return fields, files


class DictationHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(BASE_DIR), **kwargs)

    def send_json(self, payload: dict[str, Any], status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if urlparse(self.path).path == "/api/health":
            self.send_json({"ok": True})
            return
        super().do_GET()

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/api/extract":
            self.send_error(404)
            return

        content_type = self.headers.get("Content-Type", "")
        if not content_type.startswith("multipart/form-data"):
            self.send_json({"error": "Expected a multipart file upload."}, 400)
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            content_length = 0
        body = self.rfile.read(content_length)
        fields, files = parse_multipart(content_type, body)
        uploaded = files.get("file")
        if not uploaded:
            self.send_json({"error": "No file was uploaded."}, 400)
            return

        filename, data = uploaded
        suffix = Path(filename).suffix.lower()
        structured: list[Any] | None = None

        try:
            if suffix == ".txt":
                text = read_txt(data)
            elif suffix == ".csv":
                text, structured = read_csv_file(data)
            elif suffix == ".json":
                text, structured = read_json_file(data)
            elif suffix == ".docx":
                text = read_docx(data)
            elif suffix == ".pdf":
                text = read_pdf(data)
            elif suffix in {".xlsx", ".xlsm", ".xltx", ".xltm"}:
                text, structured = read_xlsx_file(data)
            elif suffix == ".xls":
                self.send_json({"error": "Legacy .xls files are not supported. Save the file as .xlsx and upload it again."}, 400)
                return
            else:
                self.send_json({"error": f"Unsupported file type: {suffix or 'unknown'}"}, 400)
                return
        except Exception as exc:
            self.send_json({"error": f"The file could not be read: {exc}"}, 400)
            return

        if structured is not None:
            items = [normalize_structured_row(row, filename) for row in structured]
            items = [item for item in items if item]
        else:
            if not text.strip():
                self.send_json({"error": "No readable text was found. Scanned PDFs need OCR before importing."}, 400)
                return
            items = extract_items(
                text=text,
                source=filename,
                words=field_bool(fields, "words"),
                expressions=field_bool(fields, "expressions"),
            )

        self.send_json({"items": items, "count": len(items), "source": filename})

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")


def main() -> None:
    mimetypes.add_type("text/javascript", ".js")
    server = ThreadingHTTPServer((HOST, PORT), DictationHandler)
    print(f"Personal Dictation Studio is running at http://{HOST}:{PORT}")
    print("Press Control-C to stop the server.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
