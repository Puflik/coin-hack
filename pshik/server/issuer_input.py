"""Bounded local readers. No spreadsheet evaluation, file extraction or remote transcription."""
import io
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile


def spreadsheet(data):
    with zipfile.ZipFile(io.BytesIO(data)) as book:
        files = book.infolist()
        names = {f.filename for f in files}
        if (len(files) > 80 or len(names) != len(files) or sum(f.file_size for f in files) > 3000000
                or any(f.flag_bits & 1 or f.compress_type not in (0, 8) for f in files)
                or any(re.search(r'\.bin$|externalLinks|embeddings|macrosheets', n, re.I) for n in names)
                or [n for n in names if re.fullmatch(r'xl/worksheets/[^/]+\.xml', n)] != ['xl/worksheets/sheet1.xml']):
            raise ValueError

        def read(name):
            raw = book.read(name)
            if b'<!' in raw or b'\x00' in raw:
                raise ValueError
            root = ET.fromstring(raw.decode('utf-8-sig'))
            for tag in root.iter():
                tag.tag = tag.tag.split('}')[-1]
                if tag.tag in ('f', 'hyperlink', 'externalReference') or tag.get('TargetMode') == 'External':
                    raise ValueError
            return root

        for name in names:
            if name.endswith('.rels'):
                read(name)
        strings = []
        if 'xl/sharedStrings.xml' in names:
            strings = [''.join(t.text or '' for t in s.iter('t')) for s in read('xl/sharedStrings.xml').findall('si')]
        lines = []
        for row in read('xl/worksheets/sheet1.xml').findall('sheetData/row'):
            values = []
            for cell in row.findall('c'):
                if cell.get('t') == 'inlineStr':
                    text = ''.join(t.text or '' for t in cell.iter('t'))
                elif cell.get('t') == 's' and re.fullmatch('[0-9]{1,6}',cell.findtext('v','')):
                    text = strings[int(cell.findtext('v'))]
                elif not len(cell):
                    continue
                else:
                    raise ValueError
                text = text.strip()
                if not text or len(text)>400 or re.search(r'^[=+@-]|[\r\n]', text):
                    raise ValueError
                values.append(text)
            if not values:
                continue
            if len(values)>2 or len(lines)>=25 or row.get('hidden') in ('1','true'):
                raise ValueError
            lines.append(' — '.join(values))
        return '\n'.join(lines)


def speech(data):
    import vosk
    # Restrict the demuxer as well as protocols. Do not follow playlists.
    kind = (b'OggS', b'RIFF', b'\x1aE\xdf\xa3')
    fmt = next((name for prefix,name in zip(kind,('ogg','wav','matroska')) if data.startswith(prefix)), None)
    if not fmt:
        raise ValueError
    audio = subprocess.run(['ffmpeg','-nostdin','-v','error','-protocol_whitelist','pipe','-f',fmt,
                            '-i','pipe:0','-t','61','-ac','1','-ar','16000','-f','s16le','pipe:1'],
                           input=data,stdout=subprocess.PIPE,timeout=10,check=True).stdout
    if not audio or len(audio)>60*32000:
        raise ValueError
    vosk.SetLogLevel(-1)
    recognizer = vosk.KaldiRecognizer(vosk.Model(os.environ['PSH_VOSK_MODEL']), 16000)
    parts = []
    for pos in range(0,len(audio),8000):
        if recognizer.AcceptWaveform(audio[pos:pos+8000]):
            parts.append(json.loads(recognizer.Result())['text'])
    parts.append(json.loads(recognizer.FinalResult())['text'])
    return ' '.join(parts)


if __name__ == '__main__':
    try:
        payload = sys.stdin.buffer.read(600001)
        if not payload or len(payload)>600000:
            raise ValueError
        text = {'xlsx':spreadsheet, 'voice':speech}[sys.argv[1]](payload)
        sys.stdout.buffer.write(text.encode('utf-8'))
    except (ImportError,FileNotFoundError):
        sys.exit(3)
    except Exception:
        sys.exit(2)
