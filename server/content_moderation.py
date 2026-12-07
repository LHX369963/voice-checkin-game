# AI-created: company=OpenAI; model=GPT-6; agent=Codex; date=2026-12-07
"""使用随项目部署的本地词库，对用户公开文本做初步筛查。"""
import re
import unicodedata
from pathlib import Path


def normalize_text(text):
    """统一大小写、全半角，并去除空白、标点和不可见格式字符。"""
    return ''.join(
        char for char in unicodedata.normalize('NFKC', text).casefold()
        if not char.isspace() and unicodedata.category(char)[0] not in 'PZCS'
    )


def load_pattern():
    """启动时加载本地词库；英文词条增加边界，避免误伤英文昵称。"""
    words = {
        normalize_text(line.strip())
        for line in Path(__file__).with_name('sensitive_words.txt').read_text(encoding='utf-8').splitlines()
        if line.strip() and not line.lstrip().startswith('#')
    }
    words.discard('')
    if not words:
        raise RuntimeError('内容审查词库为空')
    patterns = []
    for word in sorted(words, key=lambda value: (-len(value), value)):
        pattern = re.escape(word)
        # 单字按完整字段匹配，避免“日、妈、爸”等词条误伤正常句子。
        if len(word) == 1:
            pattern = r'\A' + pattern + r'\Z'
        else:
            if word[0].isascii() and word[0].isalnum():
                pattern = r'(?<![a-z0-9])' + pattern
            if word[-1].isascii() and word[-1].isalnum():
                pattern += r'(?![a-z0-9])'
        patterns.append(pattern)
    return re.compile('|'.join(patterns))


WORD_PATTERN = load_pattern()


def check_content(text, label):
    """拒绝命中词条的字段；不修改原文、不记录命中内容。"""
    if WORD_PATTERN.search(normalize_text(text)):
        raise ValueError(f'{label}包含不适宜内容，请修改后重试')
