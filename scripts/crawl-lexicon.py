#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
互联网技术词采集器 → 重新生成系统词典库 data/lexicon/indekkusu.db

思路：直接覆盖生成一份全新的词典库，不是增量合并。
      （用户库 userData/indekkusu.db 是另一个独立文件，含知识库/会话/用户词典，不受影响。）

数据源（全部免 API key）：
  1. Wikipedia 英文技术分类页：词条标题 + 首段简介 + 中文别名（langlinks）
  2. GitHub 高星开源项目：项目名 + 描述 + language/topics 推断分类
  3. Stack Overflow 热门标签 + tag wiki 简介
  4. IT 软件名称：软件专属 Wikipedia 分类 + 必采软件名清单（Navicat / Adobe Photoshop 等商业软件），
     统一归 tool，Wikipedia 无简介也入库
  5. 词条 Logo：Simple Icons（技术品牌 SVG）→ Wikipedia pageimages → GitHub 组织头像 → 官网 favicon，
     下载后转 base64 data URI 存进 terms.icon，前端可直接 <img src> 显示。

用法：
  python3 scripts/crawl-lexicon.py                          # 默认配额采集并覆盖生成新库（含图标）
  python3 scripts/crawl-lexicon.py --max-wiki 3000 --max-github 1000 --max-so 2000 --max-software 1500
  python3 scripts/crawl-lexicon.py --dry-run                # 只采集统计，不写库
  python3 scripts/crawl-lexicon.py --no-cache               # 禁用缓存
  python3 scripts/crawl-lexicon.py --no-icons               # 不采集图标（保留旧库已有图标）
  python3 scripts/crawl-lexicon.py --icon-limit 5000        # 最多为多少个词附图标（默认 3000）
  python3 scripts/crawl-lexicon.py --sources software       # 只补采 IT 软件名称

分类集合与 TS 端一致：language / framework / database / middleware / infra / tool / concept / other
依赖：requests（pip3 install requests），其余全部标准库。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import os
import re
import sqlite3
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

try:
    import requests
    from requests.adapters import HTTPAdapter
    from urllib3.util.retry import Retry
except ImportError:
    sys.exit("缺少 requests，请先执行：pip3 install requests")

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data" / "lexicon" / "indekkusu.db"
DEFAULT_CACHE = ROOT / "data" / "lexicon" / ".crawl-cache"

WIKI_API = "https://en.wikipedia.org/w/api.php"
WIKI_ZH_API = "https://zh.wikipedia.org/w/api.php"
GITHUB_API = "https://api.github.com/search/repositories"
SO_API = "https://api.stackexchange.com/2.3"
SIMPLE_ICONS_INDEX_URL = "https://cdn.jsdelivr.net/npm/simple-icons@latest/_data/simple-icons.json"
# 直接用 npm 包里的 SVG 文件，比 cdn.simpleicons.org 稳定（后者部分 slug 会 404）
SIMPLE_ICONS_ICON_URL = "https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/{slug}.svg"

CATEGORIES = ("language", "framework", "database", "middleware", "infra", "tool", "concept", "other")

# Simple Icons 目录里没有的常用别名：规范词 → CDN slug
ICON_SLUG_OVERRIDES = {
    "net": "dotnet", "dotnet": "dotnet", "csharp": "csharp", "cplusplus": "cplusplus",
    "node": "nodejs", "vscode": "visualstudiocode", "golang": "go", "k8s": "kubernetes",
}

UA = "IndekkusuTermCrawler/1.0 (technical lexicon builder; contact: local-dev)"

#  Wikipedia 技术分类种子（en.wikipedia.org Category:*）
WIKI_SEEDS = [
    "Category:Software",
    "Category:Programming languages",
    "Category:Computer science",
    "Category:Data structures",
    "Category:Algorithms",
    "Category:Database management systems",
    "Category:Web frameworks",
    "Category:Operating systems",
    "Category:Computer networks",
    "Category:Cloud computing",
    "Category:DevOps",
    "Category:Version control systems",
    "Category:Computer security",
    "Category:Machine learning",
    "Category:Distributed computing",
    "Category:Free software",
    "Category:Open-source software",
    "Category:Protocol (computing)",
    "Category:Software engineering",
    "Category:Graphical user interface",
    "Category:Command-line software",
    "Category:Text editors",
    "Category:Integrated development environments",
    "Category:NoSQL",
    "Category:Containerization (computing)",
]

# IT 软件 / 应用软件专属 Wikipedia 分类（区别于偏语言、框架、算法概念的技术分类）
SOFTWARE_WIKI_CATEGORIES = [
    "Category:Proprietary software",
    "Category:Application software",
    "Category:Freeware",
    "Category:Shareware",
    "Category:Integrated development environments",
    "Category:Text editors",
    "Category:Raster graphics editors",
    "Category:Vector graphics editors",
    "Category:3D computer graphics software",
    "Category:Video editing software",
    "Category:Audio editing software",
    "Category:Web browsers",
    "Category:Email clients",
    "Category:Office suites",
    "Category:Note-taking software",
    "Category:Project management software",
    "Category:Collaborative software",
    "Category:File managers",
    "Category:File archivers",
    "Category:Terminal emulators",
    "Category:Antivirus software",
    "Category:Backup software",
    "Category:Password managers",
    "Category:Remote desktop software",
    "Category:Media players",
]

# 必采 IT 软件名：商业/专有软件分类页常覆盖不到，直接按标题取简介（Wikipedia 无简介也入库）
SOFTWARE_SEED_TITLES = [
    # 数据库客户端 / 数据工具
    "Navicat", "DBeaver", "DataGrip", "pgAdmin", "HeidiSQL", "TablePlus", "SQLyog",
    "Toad (software)", "Oracle SQL Developer", "MongoDB Compass", "DbVisualizer",
    # 设计 / 图形 / 多媒体
    "Adobe Photoshop", "Adobe Illustrator", "Adobe InDesign", "Adobe Premiere Pro",
    "Adobe After Effects", "Adobe Lightroom", "Adobe XD", "Figma", "Sketch (software)",
    "Canva", "Affinity Photo", "Affinity Designer", "GIMP", "Inkscape", "CorelDRAW",
    "Blender", "Axure RP", "Balsamiq", "Snipaste",
    # IDE / 编辑器
    "IntelliJ IDEA", "WebStorm", "PyCharm", "GoLand", "CLion", "PhpStorm", "RubyMine",
    "Visual Studio", "Visual Studio Code", "Eclipse (software)", "NetBeans",
    "Sublime Text", "Atom (text editor)", "Vim (text editor)", "Emacs", "Notepad++",
    "UltraEdit", "Typora", "Obsidian (software)", "Xcode", "Android Studio",
    # 协作 / 办公 / 效率
    "Notion (productivity software)", "Slack", "Microsoft Teams", "Trello", "Jira",
    "Confluence (software)", "Microsoft Office", "LibreOffice", "WPS Office",
    "Evernote", "OneNote", "Todoist", "Airtable", "Xmind", "MindManager",
    # 网络 / 系统 / 运维
    "Postman (software)", "Insomnia (software)", "Wireshark", "Fiddler (software)",
    "Charles Proxy", "PuTTY", "WinSCP", "FileZilla", "MobaXterm", "Xshell",
    "TeamViewer", "AnyDesk", "VMware Workstation", "VirtualBox", "7-Zip", "WinRAR",
    "Total Commander", "Beyond Compare", "WinMerge", "SourceTree", "GitKraken",
    "GitHub Desktop", "Everything (software)", "Process Explorer",
    # 浏览器
    "Google Chrome", "Mozilla Firefox", "Microsoft Edge", "Safari (web browser)",
    "Opera (web browser)", "Brave (web browser)", "Vivaldi (web browser)",
]

# 官网域名兜底：Wikipedia / Simple Icons 都没有 logo 时，用 DuckDuckGo favicon 服务
SOFTWARE_ICON_DOMAINS = {
    "navicat": "navicat.com", "dbeaver": "dbeaver.io", "datagrip": "jetbrains.com",
    "tableplus": "tableplus.com", "sqlyog": "webyog.com", "heidisql": "heidisql.com",
    "pgadmin": "pgadmin.org", "typora": "typora.io", "obsidian": "obsidian.md",
    "xmind": "xmind.net", "notion": "notion.so", "todoist": "todoist.com",
    "airtable": "airtable.com", "canva": "canva.com", "figma": "figma.com",
    "axure rp": "axure.com", "snipaste": "snipaste.com", "wps office": "wps.com",
    "mobaxterm": "mobatek.net", "xshell": "netsarang.com", "anydesk": "anydesk.com",
    "teamviewer": "teamviewer.com", "everything": "voidtools.com",
    "total commander": "ghisler.com", "beyond compare": "scootersoftware.com",
    "sourcetree": "atlassian.com", "gitkraken": "gitkraken.com",
    "postman": "postman.com", "insomnia": "insomnia.rest", "wireshark": "wireshark.org",
    "adobe photoshop": "adobe.com", "adobe illustrator": "adobe.com",
    "adobe premiere pro": "adobe.com", "adobe after effects": "adobe.com",
    "adobe xd": "adobe.com", "photoshop": "adobe.com",
}

# 必采词条：分类页覆盖不到、但常被问到的软件/概念，直接按标题取简介
WIKI_SEED_TITLES = [
    "Hadoop", "Java", "Navicat", "Adobe Photoshop", "Spring Boot", "GitHub", "Bloom filter",
    "Spring Framework", "Apache Spark", "Apache Flink", "Kafka", "Redis", "MySQL", "PostgreSQL",
    "MongoDB", "Docker", "Kubernetes", "Nginx", "Git", "Linux", "TensorFlow", "PyTorch",
    "Redis", "Elasticsearch", "RabbitMQ", "Zookeeper", "Memcached", "HBase", "Hive", "Flink",
    "IntelliJ IDEA", "Visual Studio Code", "WebStorm", "Eclipse", "Postman", "Figma", "Navicat",
    "Photoshop", "GraphQL", "gRPC", "Protocol Buffers", "Bloom filter", "Consistent hashing",
    "CAP theorem", "Paxos (computer science)", "Raft (algorithm)", "Distributed hash table",
]

# 歧义词/关键条目：用明确的 Wikipedia 标题强制取简介，避免 "Java" 命中爪哇岛等地名条目
# 规范词 → (语言, 精确标题)
FORCE_NOTE_TITLES = {
    "java": ("en", "Java (programming language)"),
    "photoshop": ("en", "Adobe Photoshop"),
    "adobe photoshop": ("en", "Adobe Photoshop"),
    "navicat": ("en", "Navicat"),
    "bloom filter": ("en", "Bloom filter"),
    "布隆过滤器": ("zh", "布隆过滤器"),
    "spring boot": ("en", "Spring Boot"),
    "hadoop": ("en", "Apache Hadoop"),
}

# 已知词 → 分类（从现有库读取，保证基础词分类精确）；爬虫词用关键词规则兜底
KNOWN_CATEGORY: dict[str, str] = {}

# 分类关键词（命中即加分，取最高分；短语在前，避免误判）
CATEGORY_RULES: dict[str, list[str]] = {
    "language": [
        "programming language", "scripting language", "markup language", "query language",
        "functional programming", "object-oriented language", "dynamically typed", "compiler",
        "interpreter", "syntax", "language specification",
    ],
    "framework": [
        "framework", "library", "software development kit", " sdk", "react", "spring",
        "vue", "angular", "django", "flask", "express", "node.js", "hibernate", "tensor",
        "pytorch", "machine learning framework", "web framework", "application framework",
    ],
    "database": [
        "database", "dbms", "relational", "nosql", "sql", "query engine", "data store",
        "data storage", "key-value store", "document store", "graph database", "indexing",
        "postgres", "mysql", "mongodb", "redis", "sqlite", "elasticsearch", "clickhouse",
    ],
    "middleware": [
        "message broker", "message queue", "message-oriented", "middleware", "rpc",
        "remote procedure call", "event streaming", "kafka", "rabbitmq", "mqtt", "grpc",
        "api gateway", "service mesh", "load balancer", "proxy server",
    ],
    "infra": [
        "container", "docker", "kubernetes", "orchestration", "cloud computing", "operating system",
        "kernel", "virtualization", "server", "network protocol", "computer network", "devops",
        "continuous integration", "ci/cd", "infrastructure", "distributed system", "linux",
        "windows server", "load balancing", "cdn", "dns", "web server",
    ],
    "tool": [
        "text editor", "code editor", "integrated development environment", "ide", "command-line",
        "cli tool", "version control", "git", "browser", "plugin", "extension", "debugger",
        "build tool", "package manager", "virtual machine", "design software", "graphics software",
        "database client", "ftp client", "monitoring tool", "navicat", "photoshop", "webstorm",
        "visual studio", "intellij", " postman", "figma", "jira", "terminal",
    ],
    "concept": [
        "algorithm", "data structure", "design pattern", "protocol", "filter", "probabilistic",
        "theory", "paradigm", "architecture", "consistency", "consensus", "hashing", "encryption",
        "cache", "bloom filter", "algorithm", "computational complexity", "machine learning",
        "neural network", "compiler design", "state machine", "finite state", "graph theory",
    ],
}


@dataclass
class Candidate:
    term: str
    label: str
    note: str
    category: str
    source: str
    # 图标相关：icon 为已有 base64 data URI；hint 用于 Simple Icons 匹配；url 为直链兜底
    icon: str = ""
    icon_hint: str = ""
    icon_url: str = ""
    # 连写/中文别名指向主词，采集完成后继承主词图标
    icon_from: str = ""


def log(*args: Any) -> None:
    print(*args, file=sys.stderr, flush=True)


def normalize_term(text: str) -> str:
    """与 TS 端 normalizeTech 一致：去空白、小写、合并空格。"""
    text = (text or "").strip()
    text = re.sub(r"\s+", " ", text)
    return text.lower()


def clean_text(text: str, limit: int = 400) -> str:
    """去 HTML 标签、解码实体、压空白、截断，作为 note 简介。"""
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[:limit].rstrip() + "…"
    return text


def categorize(term: str, note: str, hint: str = "") -> str:
    """给词条分类：已知词表精确命中 → 关键词评分 → other。"""
    t = normalize_term(term)
    if t in KNOWN_CATEGORY:
        return KNOWN_CATEGORY[t]
    text = f" {t} {note.lower()} {hint.lower()} "
    scores: dict[str, int] = {}
    for cat, keywords in CATEGORY_RULES.items():
        score = 0
        for kw in keywords:
            if kw in text:
                score += 3 if len(kw.split()) > 1 else 1
        scores[cat] = score
    best = max(scores, key=lambda c: scores[c])
    return best if scores[best] > 0 else "other"


class Client:
    """带缓存 + 限速 + 重试的 JSON 请求客户端。"""

    def __init__(self, cache_dir: Path, no_cache: bool, cache_ttl: int, min_interval: float, token: str = ""):
        self.cache_dir = cache_dir
        self.no_cache = no_cache
        self.cache_ttl = cache_ttl
        self.min_interval = min_interval
        self.token = token
        self.last_request: dict[str, float] = {}
        self.session = requests.Session()
        retry = Retry(total=3, backoff_factor=0.8, status_forcelist=(429, 500, 502, 503, 504))
        self.session.mount("https://", HTTPAdapter(max_retries=retry))
        if not no_cache:
            self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _cache_path(self, url: str, params: dict[str, Any]) -> Path:
        raw = (url + "?" + "&".join(f"{k}={v}" for k, v in sorted(params.items()))).encode()
        return self.cache_dir / (hashlib.sha256(raw).hexdigest() + ".json")

    def get_json(self, url: str, params: dict[str, Any], source: str = "") -> dict[str, Any] | None:
        cache_path = self._cache_path(url, params)
        if not self.no_cache and cache_path.exists():
            age = time.time() - cache_path.stat().st_mtime
            if age < self.cache_ttl:
                try:
                    return json.loads(cache_path.read_text(encoding="utf-8"))
                except Exception:
                    pass
        host = url.split("/")[2]
        wait = self.min_interval - (time.time() - self.last_request.get(host, 0))
        if wait > 0:
            time.sleep(wait)
        headers = {"User-Agent": UA, "Accept": "application/json"}
        if self.token and "github.com" in host:
            headers["Authorization"] = f"Bearer {self.token}"
        try:
            resp = self.session.get(url, params=params, headers=headers, timeout=25)
            resp.raise_for_status()
            data = resp.json()
        except Exception as exc:
            log(f"  [warn] {source or host} 请求失败：{exc}")
            return None
        finally:
            self.last_request[host] = time.time()
        if not self.no_cache:
            try:
                cache_path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            except Exception:
                pass
        return data


def wiki_category_titles(client: Client, category: str, limit: int) -> list[str]:
    titles: list[str] = []
    params: dict[str, Any] = {
        "action": "query", "list": "categorymembers", "cmtitle": category,
        "cmnamespace": "0", "cmlimit": "500", "format": "json",
    }
    while len(titles) < limit:
        data = client.get_json(WIKI_API, params, f"wiki-category {category}")
        if not data:
            break
        for m in data.get("query", {}).get("categorymembers", []):
            title = m.get("title", "")
            if title:
                titles.append(title)
        if "continue" not in data:
            break
        params.update(data["continue"])
    log(f"  {category}: {len(titles)} 条")
    return titles[:limit]


def wiki_extracts(client: Client, lang: str, titles: list[str]) -> dict[str, str]:
    """批量取词条首段简介，返回 {title: extract}。"""
    api = WIKI_API if lang == "en" else WIKI_ZH_API
    result: dict[str, str] = {}
    for i in range(0, len(titles), 20):
        batch = titles[i:i + 20]
        params = {
            "action": "query", "prop": "extracts", "titles": "|".join(batch),
            "exintro": "1", "explaintext": "1", "redirects": "1", "format": "json",
        }
        data = client.get_json(api, params, f"wiki-extract {lang}")
        if not data:
            continue
        for page in data.get("query", {}).get("pages", {}).values():
            title = page.get("title")
            extract = page.get("extract", "")
            if title and extract:
                result[title] = clean_text(extract)
    return result


def wiki_zh_aliases(client: Client, titles: list[str]) -> dict[str, str]:
    """批量取英文词条的中文别名，返回 {en_title: zh_title}。"""
    result: dict[str, str] = {}
    for i in range(0, len(titles), 50):
        batch = titles[i:i + 50]
        params = {
            "action": "query", "prop": "langlinks", "titles": "|".join(batch),
            "lllang": "zh", "format": "json",
        }
        data = client.get_json(WIKI_API, params, "wiki-langlinks zh")
        if not data:
            continue
        for page in data.get("query", {}).get("pages", {}).values():
            en_title = page.get("title")
            for link in page.get("langlinks", []):
                zh = link.get("*") or (link.get("title") if isinstance(link, dict) else "")
                if en_title and zh:
                    result[en_title] = zh
    return result


def valid_term(term: str) -> bool:
    if not term or len(term) < 2 or len(term) > 80:
        return False
    if term.isdigit():
        return False
    low = term.lower()
    # 过滤列表页/索引页/词汇表/大纲页，这些不是"技术词"
    skip_prefix = ("list of", "index of", "outline of", "glossary of", "comparison of",
                   "category:", "liste of", "附录")
    if any(low.startswith(p) for p in skip_prefix):
        return False
    if re.search(r"[\n\r\t]", term):
        return False
    return True


def collect_wikipedia(client: Client, limit: int, with_zh: bool) -> list[Candidate]:
    log(f"[wikipedia] 采集技术分类（上限 {limit} 条）…")
    titles: list[str] = []
    per_cat = max(60, limit // len(WIKI_SEEDS) + 40)
    for cat in WIKI_SEEDS:
        if len(titles) >= limit:
            break
        titles.extend(wiki_category_titles(client, cat, per_cat))
    # 必采标题插到最前，确保不被 limit 截断
    titles = list(dict.fromkeys(WIKI_SEED_TITLES + titles))
    titles = [t for t in titles if valid_term(t)][:limit]
    log(f"[wikipedia] 去重后 {len(titles)} 个词条，拉取简介…")
    extracts = wiki_extracts(client, "en", titles)

    candidates: list[Candidate] = []
    for title in titles:
        note = extracts.get(title, "")
        if len(note) < 20:
            continue
        term = normalize_term(title)
        if not valid_term(term):
            continue
        candidates.append(Candidate(term, title, note, categorize(title, note), "wikipedia", icon_hint=title))

    if with_zh:
        log(f"[wikipedia] 拉取 {len(titles)} 个中文别名…")
        aliases = wiki_zh_aliases(client, titles)
        zh_to_en = {zh: en for en, zh in aliases.items()}
        zh_titles = [z for z in dict.fromkeys(aliases.values()) if valid_term(z)][:limit]
        log(f"[wikipedia] 中文别名 {len(zh_titles)} 个，拉取中文简介…")
        zh_extracts = wiki_extracts(client, "zh", zh_titles)
        for zh in zh_titles:
            note = zh_extracts.get(zh, "")
            term = normalize_term(zh)
            if len(term) < 2 or not valid_term(term):
                continue
            # 中文别名用对应英文标题找图标（Simple Icons 只收英文品牌名）
            en_title = zh_to_en.get(zh, "")
            candidates.append(Candidate(term, zh, note or f"中文名：{zh}", categorize(zh, note),
                                        "wikipedia-zh", icon_hint=en_title,
                                        icon_from=normalize_term(en_title)))

    # 歧义词矫正：按明确标题重取简介并强制覆盖同名候选（如 java → 编程语言而非爪哇岛）
    by_term = {normalize_term(c.term): c for c in candidates}
    for norm, (lang, exact_title) in FORCE_NOTE_TITLES.items():
        forced = wiki_extracts(client, lang, [exact_title]).get(exact_title)
        if not forced:
            continue
        c = by_term.get(norm)
        if c:
            c.note = forced
            if not c.icon_hint:
                c.icon_hint = exact_title
        else:
            candidates.append(Candidate(norm, norm, forced, categorize(norm, forced), "wikipedia", icon_hint=exact_title))
    return candidates


def collect_github(client: Client, limit: int, min_stars: int) -> list[Candidate]:
    log(f"[github] 采集高星开源项目（>{min_stars} stars，上限 {limit}）…")
    candidates: list[Candidate] = []
    page = 1
    # GitHub 搜索 API 硬上限 1000 条（10 页 × 100），第 11 页会返回 422
    while len(candidates) < limit and page <= 10:
        params = {
            "q": f"stars:>{min_stars} archived:false fork:false",
            "sort": "stars", "order": "desc", "per_page": "100", "page": str(page),
        }
        data = client.get_json(GITHUB_API, params, "github-search")
        if not data:
            break
        items = data.get("items", [])
        if not items:
            break
        for item in items:
            name = item.get("name", "")
            if not valid_term(name) or "/" in name:
                continue
            desc = clean_text(item.get("description") or "")
            lang = item.get("language") or ""
            topics = ", ".join(item.get("topics") or [])
            stars = item.get("stargazers_count", 0)
            hint = f"{lang} {topics}"
            note = f"{desc}（GitHub ⭐{stars}，语言：{lang or '未标注'}{'，主题：' + topics if topics else ''}）"
            label = name
            term = normalize_term(name)
            avatar = (item.get("owner") or {}).get("avatar_url") or ""
            candidates.append(Candidate(term, label, note, categorize(name, desc, hint), "github",
                                        icon_hint=name, icon_url=avatar))
            if len(candidates) >= limit:
                break
        if len(items) < 100:
            break
        page += 1
    log(f"[github] 采到 {len(candidates)} 个项目")
    return candidates


def collect_stackoverflow(client: Client, limit: int) -> list[Candidate]:
    log(f"[stackoverflow] 采集热门标签（上限 {limit}）…")
    tags: list[str] = []
    page = 1
    while len(tags) < limit and page <= 30:
        params = {
            "site": "stackoverflow", "sort": "popular", "order": "desc",
            "pagesize": "100", "page": str(page),
        }
        data = client.get_json(f"{SO_API}/tags", params, "so-tags")
        if not data:
            break
        items = data.get("items", [])
        if not items:
            break
        tags.extend(i.get("name", "") for i in items if i.get("name"))
        if not data.get("has_more"):
            break
        page += 1
    tags = list(dict.fromkeys(tags))[:limit]
    log(f"[stackoverflow] 取到 {len(tags)} 个标签，拉取 wiki 简介…")

    from urllib.parse import quote

    excerpts: dict[str, str] = {}
    for i in range(0, len(tags), 20):
        batch = tags[i:i + 20]
        params = {"site": "stackoverflow", "filter": "withbody"}
        # 标签含 c# / c++ / .net 等字符，路径必须 URL 编码，否则 # 会被当锚点
        tag_path = ";".join(quote(t, safe="") for t in batch)
        data = client.get_json(f"{SO_API}/tags/{tag_path}/wikis", params, "so-wikis")
        if not data:
            continue
        for item in data.get("items", []):
            tag = item.get("tag_name")
            if not tag:
                continue
            excerpt = clean_text(item.get("excerpt") or item.get("body") or "")
            if excerpt:
                excerpts[tag] = excerpt

    candidates: list[Candidate] = []
    for tag in tags:
        term = normalize_term(tag)
        if not valid_term(term):
            continue
        note = excerpts.get(tag, f"Stack Overflow 技术标签：{tag}")
        candidates.append(Candidate(term, tag, note, categorize(tag, note), "stackoverflow", icon_hint=tag))
    log(f"[stackoverflow] 采到 {len(candidates)} 个标签词")
    return candidates


def strip_disambiguation(title: str) -> str:
    """去掉 Wikipedia 消歧后缀，让匹配词更自然（Sketch (software) → sketch）。"""
    return re.sub(
        r"\s*\((?:software|text editor|web browser|productivity software|programming language|application|tool)\)\s*$",
        "", title, flags=re.I,
    ).strip()


def collect_software(client: Client, limit: int) -> list[Candidate]:
    """采集具体 IT 软件/应用名称：软件专属 Wikipedia 分类 + 必采软件名清单。

    与技术概念不同，这里统一归到 tool；Wikipedia 没简介也照样入库（占位 note），
    因为「软件名」本身就是分词表需要的词，logo 由图标阶段单独补。
    """
    log(f"[software] 采集 IT 软件名称（上限 {limit} 条）…")
    titles: list[str] = []
    per_cat = max(60, limit // len(SOFTWARE_WIKI_CATEGORIES) + 40)
    for i, cat in enumerate(SOFTWARE_WIKI_CATEGORIES, 1):
        if len(titles) >= limit:
            break
        titles.extend(wiki_category_titles(client, cat, per_cat))
        if i % 5 == 0:
            log(f"  [software] 分类进度 {i}/{len(SOFTWARE_WIKI_CATEGORIES)}，已取 {len(titles)} 个标题")
    titles = list(dict.fromkeys(SOFTWARE_SEED_TITLES + titles))
    titles = [t for t in titles if valid_term(t)][:limit]
    log(f"[software] 去重后 {len(titles)} 个软件名，拉取简介…")
    extracts = wiki_extracts(client, "en", titles)

    candidates: list[Candidate] = []
    for title in titles:
        note = extracts.get(title, "")
        if len(note) < 20:
            note = f"IT 软件 / 应用软件：{title}（Wikipedia 暂无简介）"
        term = normalize_term(strip_disambiguation(title))
        if not valid_term(term):
            continue
        candidates.append(Candidate(term, title, note, "tool", "software", icon_hint=title))
    log(f"[software] 采到 {len(candidates)} 个软件词条")
    return candidates


def load_existing_terms(db_path: Path) -> dict[str, dict[str, str]]:
    """读现有库作为基础词表（保留精确分类与简洁 note），新库会包含它们。"""
    result: dict[str, dict[str, str]] = {}
    if not db_path.exists():
        return result
    try:
        conn = sqlite3.connect(db_path)
        try:
            rows = conn.execute("SELECT term, label, category, note, COALESCE(icon, '') FROM terms")
        except sqlite3.OperationalError:
            # 旧库还没有 icon 列
            rows = conn.execute("SELECT term, label, category, note, '' FROM terms")
        for term, label, category, note, icon in rows:
            result[normalize_term(term)] = {
                "label": label, "category": category, "note": note or "", "icon": icon or "",
            }
        conn.close()
    except Exception as exc:
        log(f"[warn] 读取现有词库失败（将只用爬虫词）：{exc}")
    return result


def merge_candidates(base: dict[str, dict[str, str]], crawled: Iterable[Candidate]) -> dict[str, Candidate]:
    """合并：基础词优先（分类精确、note 简洁），爬虫词补充新词；同名词以基础词为准。"""
    merged: dict[str, Candidate] = {}
    for term, info in base.items():
        if not valid_term(term):
            continue
        # 歧义词用 FORCE_NOTE_TITLES 的精确标题找图标（如 photoshop → Adobe Photoshop）
        hint = info["label"]
        forced = FORCE_NOTE_TITLES.get(term)
        if forced:
            hint = forced[1]
        merged[term] = Candidate(term, info["label"], info["note"], info["category"], "base",
                                 icon=info.get("icon", ""), icon_hint=hint)
    for c in crawled:
        term = normalize_term(c.term)
        if not valid_term(term):
            continue
        old = merged.get(term)
        if old is None:
            merged[term] = Candidate(term, c.label, c.note, c.category, c.source,
                                     icon_hint=c.icon_hint, icon_url=c.icon_url, icon_from=c.icon_from)
        else:
            # 基础词保留精确分类/展示名，但用更详细的网络简介替换占位说明；图标只补空缺
            if not old.icon_hint:
                old.icon_hint = c.icon_hint
            if not old.icon_url:
                old.icon_url = c.icon_url
            if not old.icon_from:
                old.icon_from = c.icon_from
            if old.source == "base" and len(c.note) > len(old.note):
                merged[term] = Candidate(term, old.label, c.note, old.category, c.source,
                                         icon=old.icon, icon_hint=old.icon_hint,
                                         icon_url=old.icon_url, icon_from=old.icon_from)

    # 为含空格的纯英文词条补连写别名（spring boot → springboot），方便匹配文档里的驼峰/连写形式
    extra: dict[str, Candidate] = {}
    for c in list(merged.values()):
        if " " not in c.term or not re.fullmatch(r"[a-z0-9.+#/ -]+", c.term):
            continue
        compact = c.term.replace(" ", "")
        if len(compact) < 3 or compact in merged or compact in extra:
            continue
        extra[compact] = Candidate(compact, compact, c.note, c.category, "alias",
                                   icon=c.icon, icon_hint=c.icon_hint, icon_url=c.icon_url,
                                   icon_from=c.term)
    merged.update(extra)
    # 旧库里已存在的连写别名（如 adobephotoshop）也要指向主词，才能继承主词图标
    compact_parents = {t.replace(" ", ""): t for t in merged if " " in t}
    for term, c in merged.items():
        if not c.icon_from and term in compact_parents and compact_parents[term] != term:
            c.icon_from = compact_parents[term]
    return merged


# ------------------------------- 图标采集 -------------------------------

def icon_slug(text: str) -> str:
    """Simple Icons 官方 slug：特殊符号先转单词（. → dot、# → sharp、+ → plus）再去杂字符。

    npm 包 icons/ 下的文件名用的是这套规则，直接删符号会把 Next.js 拼成
    nextjs.svg（实际是 nextdotjs.svg）导致 404。
    """
    s = (text or "").lower().replace("+", "plus").replace(".", "dot").replace("#", "sharp")
    return re.sub(r"[^a-z0-9]", "", s)


def github_avatar(url: str, size: int) -> str:
    """GitHub avatar_url 加尺寸参数，避免下载原始大图。"""
    if not url:
        return ""
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}s={size}"


class IconFetcher:
    """图标二进制 → base64 data URI；磁盘缓存 + 格式/体积校验，线程安全。"""

    def __init__(self, cache_dir: Path, ttl: int, max_bytes: int, timeout: int):
        self.cache_dir = cache_dir
        self.ttl = ttl
        self.max_bytes = max_bytes
        self.timeout = timeout
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        self._local = threading.local()

    def _session(self) -> requests.Session:
        session = getattr(self._local, "session", None)
        if session is None:
            session = requests.Session()
            session.headers.update({"User-Agent": UA})
            self._local.session = session
        return session

    @staticmethod
    def _mime(raw: bytes) -> str:
        head = raw[:512].lower()
        if b"<svg" in head:
            return "image/svg+xml"
        if raw.startswith(b"\x89PNG\r\n\x1a\n"):
            return "image/png"
        if raw.startswith(b"\xff\xd8\xff"):
            return "image/jpeg"
        if raw.startswith((b"GIF87a", b"GIF89a")):
            return "image/gif"
        if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
            return "image/webp"
        if raw.startswith(b"\x00\x00\x01\x00"):
            return "image/x-icon"
        return ""

    def fetch(self, url: str) -> str:
        if not url:
            return ""
        cache_file = self.cache_dir / (hashlib.sha256(url.encode()).hexdigest() + ".bin")
        raw = b""
        if cache_file.exists() and time.time() - cache_file.stat().st_mtime < self.ttl:
            raw = cache_file.read_bytes()
        else:
            try:
                resp = self._session().get(url, timeout=self.timeout)
                resp.raise_for_status()
                raw = resp.content
            except Exception as exc:
                log(f"  [icon-warn] 下载失败 {url}：{exc}")
                return ""
        if not raw:
            return ""
        if len(raw) > self.max_bytes:
            log(f"  [icon-warn] 超过 {self.max_bytes} 字节，跳过：{url}")
            return ""
        mime = self._mime(raw)
        if not mime:
            log(f"  [icon-warn] 不支持的图标格式：{url}")
            return ""
        if not cache_file.exists() or cache_file.read_bytes() != raw:
            try:
                cache_file.write_bytes(raw)
            except Exception:
                pass
        return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


def cached_wiki_thumbnails(cache_dir: Path) -> tuple[dict[str, str], set[str]]:
    """按标题复用历史 pageimages 缓存，返回 (有图标题→URL, 已查询过的标题集合)。

    API 缓存是按「50 个标题一批」做 key 的，候选集合稍有变化整批就失效；
    这里直接扫已有响应按标题重建索引，重复跑不用再打上百次 Wikipedia 请求。
    """
    thumbs: dict[str, str] = {}
    queried: set[str] = set()
    if not cache_dir.exists():
        return thumbs, queried
    for f in cache_dir.glob("*.json"):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        query = data.get("query") or {}
        if not isinstance(query, dict):
            continue
        pages = query.get("pages") or []
        if not isinstance(pages, list) or not pages or not isinstance(pages[0], dict):
            continue
        # 只认 pageimages 响应（字段集合受限），排除 extracts / langlinks 等其他 query.pages
        allowed = {"pageid", "ns", "title", "thumbnail", "pageimage", "original",
                   "missing", "contentmodel", "pagelanguage", "pagelanguagehtmlcode",
                   "pagelanguagedir", "touched", "lastrevid", "length"}
        if any(not isinstance(p, dict) or not set(p) <= allowed for p in pages):
            continue
        # 整批无图的响应也要计入 queried：这些标题已确认没有缩略图，无需再请求
        batch_thumbs: dict[str, str] = {}
        for page in pages:
            title = page.get("title", "")
            if not title:
                continue
            queried.add(title)
            url = (page.get("thumbnail") or {}).get("source")
            if url:
                batch_thumbs[title] = url
                thumbs[title] = url
        # 重定向词（如 Photoshop → Adobe Photoshop）也要能按原标题命中缩略图
        for red in query.get("redirects") or []:
            frm, to = red.get("from"), red.get("to")
            if frm and to and to in batch_thumbs:
                thumbs[frm] = batch_thumbs[to]
                queried.add(frm)
    return thumbs, queried


def wiki_pageimage_map(client: Client, titles: list[str], size: int) -> dict[str, str]:
    """批量查 Wikipedia 词条缩略图，返回 {精确标题: 图片 URL}（含历史缓存命中）。"""
    result, queried = cached_wiki_thumbnails(client.cache_dir)
    pending = [t for t in titles if t not in queried]
    log(f"  [icons] 缩略图缓存命中 {len(titles) - len(pending)}/{len(titles)}，待查 {len(pending)} 个")
    for i in range(0, len(pending), 50):
        if i and i % 500 == 0:
            log(f"  [icons] pageimages 进度 {i}/{len(pending)}，已找到 {len(result)} 张")
        batch = pending[i:i + 50]
        params = {
            "action": "query", "prop": "pageimages", "piprop": "thumbnail",
            "pithumbsize": str(size), "redirects": "1", "titles": "|".join(batch),
            "format": "json", "formatversion": "2",
        }
        data = client.get_json(WIKI_API, params, "wiki-pageimages")
        if not data:
            continue
        query = data.get("query", {})
        for page in query.get("pages", []):
            url = (page.get("thumbnail") or {}).get("source")
            if url:
                result[page.get("title", "")] = url
        for red in query.get("redirects", []):
            frm, to = red.get("from"), red.get("to")
            if frm and to and to in result:
                result[frm] = result[to]
    return result


def attach_icons(merged: dict[str, Candidate], client: Client, args: argparse.Namespace,
                 cache_dir: Path, cache_ttl: int | None = None) -> dict[str, int]:
    """给词条附上 base64 图标：Simple Icons → GitHub 头像 → Wikipedia 缩略图。"""
    fetcher = IconFetcher(cache_dir, cache_ttl if cache_ttl is not None else args.icon_cache_ttl,
                          args.icon_max_bytes, args.icon_timeout)
    index = client.get_json(SIMPLE_ICONS_INDEX_URL, {}, "simple-icons-index")
    slug_index: dict[str, str] = {}
    for entry in (index or []) if isinstance(index, list) else []:
        slug = icon_slug(entry.get("title") or "")
        if not slug:
            continue
        slug_index[slug] = slug
        for aka in ((entry.get("aliases") or {}).get("aka") or []):
            s = icon_slug(aka)
            if s:
                slug_index[s] = slug
    slug_index.update(ICON_SLUG_OVERRIDES)
    log(f"[icons] Simple Icons 目录 {len(slug_index)} 个可匹配名称")

    tasks: dict[str, tuple[str, str]] = {}       # term → (url, 来源)
    wiki_titles: dict[str, list[str]] = {}       # 精确标题 → 多个 term（同一标题可对应多个别名）
    for c in merged.values():
        if c.icon:
            continue  # 旧库已有图标，直接沿用
        keys = [icon_slug(x) for x in (c.icon_hint, c.label, c.term) if x]
        matched = next((slug_index[k] for k in keys if k in slug_index), "")
        if matched:
            tasks[c.term] = (SIMPLE_ICONS_ICON_URL.format(slug=matched), "simple-icons")
        elif c.icon_url:
            tasks[c.term] = (github_avatar(c.icon_url, args.icon_size), "github")
        elif c.icon_hint and c.source in ("base", "wikipedia", "wikipedia-zh", "software"):
            terms = wiki_titles.setdefault(c.icon_hint, [])
            if c.term not in terms:
                terms.append(c.term)

    if wiki_titles:
        def wiki_priority(item: tuple[str, list[str]]) -> int:
            terms = item[1]
            if any(merged[t].source == "software" or t in FORCE_NOTE_TITLES for t in terms):
                return 0
            return 1

        if len(wiki_titles) > args.icon_wiki_limit:
            # pageimages 命中率低但请求贵（50 个标题/次且容易被限流），只查高价值词
            wiki_titles = dict(sorted(wiki_titles.items(), key=wiki_priority)[:args.icon_wiki_limit])
            log(f"[icons] 缩略图候选过多，软件名/歧义词优先截到 {len(wiki_titles)} 个（可调 --icon-wiki-limit）")
        log(f"[icons] 查询 Wikipedia 缩略图：{len(wiki_titles)} 个标题…")
        # Wikipedia 返回的标题大小写/空格/消歧后缀常与词条展示名不同，建立归一化索引回查
        hint_index: dict[str, list[str]] = {}
        for hint in wiki_titles:
            hint_index.setdefault(icon_slug(hint), []).append(hint)
        for title, url in wiki_pageimage_map(client, list(wiki_titles), args.icon_size).items():
            hints = list(dict.fromkeys([title] + hint_index.get(icon_slug(title), [])))
            for hint in hints:
                for term in wiki_titles.get(hint, []):
                    if term not in tasks:
                        tasks[term] = (url, "wikipedia")

    # 最后兜底：常见 IT 软件官网 favicon（DuckDuckGo 图标服务，免 key）
    for term, domain in SOFTWARE_ICON_DOMAINS.items():
        c = merged.get(term)
        if c and not c.icon and term not in tasks:
            tasks[term] = (f"https://icons.duckduckgo.com/ip3/{domain}.ico", "favicon")

    # 软件名优先（本轮新增的重点），其余按 merged 插入顺序（基础词在前）
    ordered_tasks = sorted(tasks.items(), key=lambda kv: 0 if merged[kv[0]].source == "software" else 1)
    selected = ordered_tasks[:args.icon_limit]
    log(f"[icons] 待下载 {len(selected)} 个图标（{args.icon_workers} 并发），实时进度每 100 个打印一次…")
    by_source: dict[str, int] = {}
    done = 0
    ok = 0
    started = time.time()
    with ThreadPoolExecutor(max_workers=args.icon_workers) as pool:
        futures = {pool.submit(fetcher.fetch, url): (term, src) for term, (url, src) in selected}
        for future in as_completed(futures):
            term, src = futures[future]
            try:
                data = future.result()
            except Exception:
                data = ""
            if data:
                merged[term].icon = data
                by_source[src] = by_source.get(src, 0) + 1
                ok += 1
            done += 1
            if done % 100 == 0 or done == len(selected):
                log(f"[icons] 进度 {done}/{len(selected)}，成功 {ok}，耗时 {time.time() - started:.0f}s")

    # 连写别名 / 中文别名继承主词图标（adobephotoshop ← adobe photoshop 等）
    inherited = 0
    for c in merged.values():
        if c.icon or not c.icon_from:
            continue
        parent = merged.get(c.icon_from)
        if parent and parent.icon:
            c.icon = parent.icon
            inherited += 1
    if inherited:
        by_source["inherited"] = inherited
        log(f"[icons] 别名继承主词图标 {inherited} 条")
    return by_source


def build_db(terms: dict[str, Candidate], output: Path, version: str, sources: dict[str, int]) -> None:
    """覆盖生成全新词典库。"""
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_suffix(".db.tmp")
    if tmp.exists():
        tmp.unlink()

    conn = sqlite3.connect(tmp)
    try:
        conn.executescript("""
            CREATE TABLE meta (
              key   TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
            CREATE TABLE terms (
              id       INTEGER PRIMARY KEY AUTOINCREMENT,
              term     TEXT NOT NULL UNIQUE,
              label    TEXT NOT NULL,
              category TEXT NOT NULL,
              note     TEXT NOT NULL DEFAULT '',
              icon     TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX idx_terms_category ON terms(category);
        """)
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        meta = {
            "version": version,
            "source": "tech-lexicon.ts + web crawl (Wikipedia/GitHub/Stack Overflow/IT software)",
            "generated_at": now,
            "term_count": str(len(terms)),
            "icon_count": str(sum(1 for c in terms.values() if c.icon)),
            "sources": json.dumps(sources, ensure_ascii=False),
        }
        conn.executemany("INSERT INTO meta (key, value) VALUES (?, ?)", list(meta.items()))

        ordered = sorted(terms.values(), key=lambda c: (c.category, c.term))
        conn.executemany(
            "INSERT INTO terms (term, label, category, note, icon) VALUES (?, ?, ?, ?, ?)",
            [(c.term, c.label, c.category, c.note, c.icon) for c in ordered],
        )
        conn.commit()
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        count = conn.execute("SELECT COUNT(*) FROM terms").fetchone()[0]
        conn.close()
        if integrity != "ok":
            raise RuntimeError(f"完整性检查失败：{integrity}")
    except Exception:
        conn.close()
        tmp.unlink(missing_ok=True)
        raise

    # 原子替换
    backup = output.with_suffix(".db.bak")
    if output.exists():
        backup.write_bytes(output.read_bytes())
    tmp.replace(output)
    log(f"[write] 已覆盖生成 {output}（备份：{backup}）")
    log(f"[write] 版本 {version}，词条 {count} 条（含图标 {meta['icon_count']} 条），完整性 {integrity}")


def main() -> None:
    parser = argparse.ArgumentParser(description="采集互联网技术词，重新生成系统词典库")
    parser.add_argument("--max-wiki", type=int, default=3000, help="Wikipedia 词条上限（默认 3000）")
    parser.add_argument("--max-github", type=int, default=1000, help="GitHub 项目上限（默认 1000）")
    parser.add_argument("--max-so", type=int, default=2000, help="Stack Overflow 标签上限（默认 2000）")
    parser.add_argument("--max-software", type=int, default=1500, help="IT 软件名称上限（默认 1500）")
    parser.add_argument("--min-stars", type=int, default=1000, help="GitHub 最低 stars（默认 1000）")
    parser.add_argument("--no-zh", action="store_true", help="不采集中文别名")
    parser.add_argument("--sources", default="wikipedia,github,stackoverflow,software", help="数据源，逗号分隔")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="输出词典库路径")
    parser.add_argument("--version", default="", help="版本号，默认在现有版本上 +1")
    parser.add_argument("--cache-ttl", type=int, default=86400, help="缓存有效期秒（默认 1 天）")
    parser.add_argument("--min-interval", type=float, default=0.15, help="同域名请求最小间隔秒")
    parser.add_argument("--no-cache", action="store_true", help="禁用缓存")
    parser.add_argument("--dry-run", action="store_true", help="只统计不写库（不下载图标）")
    parser.add_argument("--no-icons", action="store_true", help="不采集图标（旧库已有图标仍保留）")
    parser.add_argument("--icon-limit", type=int, default=3000, help="最多为多少个词附图标（默认 3000）")
    parser.add_argument("--icon-wiki-limit", type=int, default=800, help="最多查多少个 Wikipedia 缩略图标题（默认 800）")
    parser.add_argument("--icon-size", type=int, default=96, help="Wikipedia/GitHub 图标边长（默认 96）")
    parser.add_argument("--icon-max-bytes", type=int, default=12000, help="单个图标最大字节数（默认 12000）")
    parser.add_argument("--icon-workers", type=int, default=8, help="图标下载并发数（默认 8）")
    parser.add_argument("--icon-timeout", type=int, default=15, help="单个图标下载超时秒（默认 15）")
    parser.add_argument("--icon-cache-ttl", type=int, default=2592000, help="图标缓存有效期秒（默认 30 天）")
    args = parser.parse_args()

    sources = {s.strip() for s in args.sources.split(",") if s.strip()}
    token = os.environ.get("GITHUB_TOKEN", "")
    log(f"[start] 数据源={','.join(sorted(sources) or ['无'])}，配额=wiki {args.max_wiki}/github {args.max_github}/so {args.max_so}/software {args.max_software}，"
        f"图标={'关' if args.no_icons else f'开（上限 {args.icon_limit}）'}，输出={args.db}，dry-run={args.dry_run}")

    existing = load_existing_terms(args.db)
    for info in existing.values():
        cat = info["category"]
        if cat in CATEGORIES:
            KNOWN_CATEGORY[normalize_term(info["label"])] = cat
    log(f"[base] 现有基础词 {len(existing)} 条（保留精确分类）")

    client = Client(DEFAULT_CACHE, args.no_cache, args.cache_ttl, args.min_interval, token)
    crawled: list[Candidate] = []
    if "wikipedia" in sources:
        crawled.extend(collect_wikipedia(client, args.max_wiki, not args.no_zh))
    if "github" in sources:
        crawled.extend(collect_github(client, args.max_github, args.min_stars))
    if "stackoverflow" in sources:
        crawled.extend(collect_stackoverflow(client, args.max_so))
    if "software" in sources:
        crawled.extend(collect_software(client, args.max_software))

    merged = merge_candidates(existing, crawled)
    by_cat: dict[str, int] = {}
    by_src: dict[str, int] = {}
    for c in merged.values():
        by_cat[c.category] = by_cat.get(c.category, 0) + 1
        by_src[c.source] = by_src.get(c.source, 0) + 1

    log("")
    log(f"[summary] 采集 {len(crawled)} 条，合并去重后 {len(merged)} 条")
    log(f"[summary] 来源分布：{by_src}")
    log(f"[summary] 分类分布：{by_cat}")
    samples = [c for c in merged.values() if c.source != "base"][:15]
    log(f"[summary] 新增示例：{[(c.term, c.category) for c in samples]}")

    if args.dry_run:
        log("[dry-run] 未下载图标、未写入数据库")
        return

    if not args.no_icons:
        icon_ttl = 0 if args.no_cache else args.icon_cache_ttl
        by_icon = attach_icons(merged, client, args, DEFAULT_CACHE / "icons", icon_ttl)
        log(f"[summary] 新采图标：{sum(by_icon.values())} 条，来源分布：{by_icon}")
    log(f"[summary] 词条图标总数：{sum(1 for c in merged.values() if c.icon)}")

    if args.version:
        version = args.version
    else:
        try:
            version = str(int(read_meta(args.db).get("version", "4")) + 1)
        except (ValueError, TypeError):
            version = "5"

    build_db(merged, args.db, version, by_src)


def read_meta(db_path: Path) -> dict[str, str]:
    if not db_path.exists():
        return {}
    try:
        conn = sqlite3.connect(db_path)
        rows = dict(conn.execute("SELECT key, value FROM meta"))
        conn.close()
        return rows
    except Exception:
        return {}


if __name__ == "__main__":
    main()
