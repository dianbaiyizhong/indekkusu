#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
技术 / 软件「专名」词典采集器 → 重新生成系统词典库 data/lexicon/indekkusu.db

设计原则（与旧版最大的不同）：
  * 只收**命名实体**：技术框架、开源项目、著名软件（开发 / 设计 / 办公 / 运维工具）。
    例如 Spring Boot、MyBatis、RxJS、Redis、Hadoop、Photoshop、IntelliJ IDEA。
  * **不收概念词**（分布式、布隆过滤器、一致性哈希、设计模式……旧版从 Wikipedia
    分类页 / Stack Overflow 标签里捞了一大堆，导致词库膨胀到近 8000 条）。
  * 不抓随机高星 GitHub 仓库（100-days-of-ml-code 之类不是软件名）。
  * 简介一律**中文**：内置中文简介 → 中文维基百科 → en→zh 跨语言链接 → 分类中文模板。

词表白名单来自 src/main/tech-lexicon.ts 的 language/framework/database/middleware/
infra/tool 六类（跳过 concept 类），外加 SOFTWARE_SEED_TITLES / EXTRA_NAMES 中补充的
著名软件。Wikipedia 只作为**简介与图标的 enrich 数据源**，不再决定词条集合。

用法：
  python3 scripts/crawl-lexicon.py                    # 采集并覆盖生成新库（含图标）
  python3 scripts/crawl-lexicon.py --dry-run          # 只统计，不写库、不下载图标
  python3 scripts/crawl-lexicon.py --no-icons         # 不采集新图标（保留旧库已有图标）
  python3 scripts/crawl-lexicon.py --db /path/to.db   # 指定输出库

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
from typing import Any

try:
    import requests
    from requests.adapters import HTTPAdapter
    from urllib3.util.retry import Retry
except ImportError:
    sys.exit("缺少 requests，请先执行：pip3 install requests")

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data" / "lexicon" / "indekkusu.db"
DEFAULT_CACHE = ROOT / "data" / "lexicon" / ".crawl-cache"
LEXICON_TS = ROOT / "src" / "main" / "tech-lexicon.ts"

WIKI_API = "https://en.wikipedia.org/w/api.php"
WIKI_ZH_API = "https://zh.wikipedia.org/w/api.php"
SIMPLE_ICONS_INDEX_URL = "https://cdn.jsdelivr.net/npm/simple-icons@latest/_data/simple-icons.json"
SIMPLE_ICONS_ICON_URL = "https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/{slug}.svg"

CATEGORIES = ("language", "framework", "database", "middleware", "infra", "tool")
CATEGORY_ZH = {
    "language": "编程语言", "framework": "开发框架", "database": "数据库",
    "middleware": "中间件", "infra": "基础设施工具", "tool": "软件工具",
    "concept": "技术概念", "other": "技术",
}

UA = "IndekkusuTermCrawler/2.0 (named-entity lexicon; local-dev)"

# Simple Icons 目录里没有的常用别名：规范词 → CDN slug
ICON_SLUG_OVERRIDES = {
    "net": "dotnet", "dotnet": "dotnet", "csharp": "csharp", "cplusplus": "cplusplus",
    "node": "nodejs", "vscode": "visualstudiocode", "golang": "go", "k8s": "kubernetes",
}

# 著名软件名（tech-lexicon 未覆盖的补充）：标题 → 分类
EXTRA_NAMES: dict[str, str] = {
    "GCC": "tool", "Clang": "tool", "LLVM": "tool", "CMake": "tool",
    "Apache Tomcat": "middleware", "Netty": "framework", "Lombok": "framework",
    "Jackson": "framework", "Log4j": "framework", "AutoCAD": "tool",
    "Visual Studio Code": "tool", "Adobe Photoshop": "tool", "Adobe Illustrator": "tool",
    "Google Chrome": "tool", "Mozilla Firefox": "tool", "Microsoft Edge": "tool",
    "GitHub Desktop": "tool", "Postman": "tool", "Vmware Workstation": "tool",
}

# 常用简称 / 口语名 → 白名单里的规范词（用户常说的短名也能命中）
SHORT_ALIASES: dict[str, str] = {
    "idea": "intellij idea",
}

# Wikipedia 上消歧 / 别名：规范词 → 精确的中文维基标题
ZH_TITLE_OVERRIDES: dict[str, str] = {
    "java": "Java (编程语言)", "photoshop": "Adobe Photoshop",
    "adobe photoshop": "Adobe Photoshop", "hadoop": "Apache Hadoop",
    "spark": "Apache Spark", "flink": "Apache Flink", "kafka": "Apache Kafka",
    "spring boot": "Spring Boot", "intellij idea": "IntelliJ IDEA",
    "vs code": "Visual Studio Code", "vue": "Vue.js", "electron": "Electron (软件框架)",
    "redis": "Redis", "mongodb": "MongoDB", "docker": "Docker",
    "kubernetes": "Kubernetes", "nginx": "Nginx", "git": "Git",
    "github": "GitHub", "figma": "Figma", "postman": "Postman",
}

# 高质量中文简介：优先使用，保证用户点名的高频词一定有像样的中文介绍
CURATED_ZH_NOTES: dict[str, str] = {
    "java": "Java 是一种广泛使用的面向对象编程语言，由 Sun Microsystems 于 1995 年推出，现由 Oracle 维护，常用于企业级应用与 Android 开发。",
    "python": "Python 是一种简洁易读的通用编程语言，支持面向对象与函数式等多种范式，广泛用于数据分析、人工智能和 Web 开发。",
    "javascript": "JavaScript 是一种运行在浏览器中的脚本语言，也是 Node.js 的服务端语言，是 Web 前端开发的核心技术之一。",
    "typescript": "TypeScript 是 JavaScript 的超集，增加了静态类型系统，由微软开发，可在编译期发现类型错误并生成标准 JavaScript。",
    "go": "Go 是谷歌开发的开源编程语言，语法简洁、原生支持并发，适合构建高性能服务端和云原生应用。",
    "golang": "Go 是谷歌开发的开源编程语言，语法简洁、原生支持并发，适合构建高性能服务端和云原生应用。",
    "rust": "Rust 是一门注重内存安全与性能的系统级编程语言，通过所有权机制在无垃圾回收的前提下避免数据竞争。",
    "kotlin": "Kotlin 是一种运行在 JVM 上的现代编程语言，由 JetBrains 开发，是 Android 官方推荐的开发语言。",
    "swift": "Swift 是苹果公司开发的编程语言，用于 iOS、macOS 等平台的应用开发，语法安全简洁。",
    "c++": "C++ 是在 C 语言基础上发展而来的通用编程语言，支持面向对象与泛型编程，常用于系统软件、游戏和高性能计算。",
    "c#": "C# 是微软推出的面向对象编程语言，主要运行在 .NET 平台上，广泛用于企业应用和 Unity 游戏开发。",
    "php": "PHP 是一种服务器端脚本语言，专为 Web 开发设计，被 WordPress、Laravel 等大量网站和框架使用。",
    "ruby": "Ruby 是一种动态、面向对象的脚本语言，以简洁优雅的语法著称，常与 Rails 框架搭配使用。",
    "scala": "Scala 是一种融合面向对象与函数式编程的语言，运行在 JVM 上，是 Spark 等大数据框架的主要实现语言。",
    "sql": "SQL 是结构化查询语言，用于管理和查询关系型数据库，是数据库操作的标准语言。",
    "html": "HTML 是超文本标记语言，用于描述网页的结构与内容，是构建 Web 页面的基础。",
    "css": "CSS 是层叠样式表，用于控制网页的视觉呈现，包括布局、颜色和字体等样式。",
    "node.js": "Node.js 是基于 Chrome V8 引擎的 JavaScript 运行时，让 JavaScript 能在服务端运行，适合高并发 I/O 应用。",
    "spring boot": "Spring Boot 是基于 Spring 框架的开源 Java 开发框架，通过约定优于配置简化 Spring 应用的创建与部署。",
    "spring": "Spring 是一个轻量级 Java 企业级应用框架，提供依赖注入、面向切面编程等核心能力。",
    "mybatis": "MyBatis 是一个 Java 持久层框架，通过 XML 或注解将 SQL 语句与 Java 对象映射，简化数据库访问。",
    "rxjs": "RxJS 是 JavaScript 的响应式编程库，使用可观察对象（Observable）处理异步和基于事件的程序。",
    "redis": "Redis 是一个开源的内存键值数据库，支持多种数据结构，常用于缓存、消息队列和实时数据处理。",
    "hadoop": "Hadoop 是 Apache 的开源分布式计算框架，基于 MapReduce 与 HDFS 实现对海量数据的存储与处理。",
    "react": "React 是 Meta 开源的 JavaScript 前端库，采用组件化和虚拟 DOM，用于构建交互式用户界面。",
    "vue": "Vue 是一个开源的 JavaScript 前端框架，以响应式数据绑定和组件化著称，易学易用。",
    "angular": "Angular 是谷歌维护的前端框架，提供完整的 MVC 架构、依赖注入和强类型支持。",
    "django": "Django 是一个 Python Web 框架，遵循模型-视图-控制器模式，内置 ORM 和后台管理，强调快速开发。",
    "flask": "Flask 是一个轻量级 Python Web 框架，核心简洁、易于扩展，适合小型应用和微服务。",
    "express": "Express 是 Node.js 上最流行的 Web 应用框架，提供路由和中间件机制，用于构建 API 和 Web 服务。",
    "flutter": "Flutter 是谷歌开源的跨平台 UI 框架，使用 Dart 语言，可一套代码构建 iOS、Android 和桌面应用。",
    "electron": "Electron 是开源框架，可用 Web 技术（HTML、CSS、JavaScript）构建跨平台桌面应用。",
    "tensorflow": "TensorFlow 是谷歌开源的机器学习框架，支持深度学习模型的构建、训练与部署。",
    "pytorch": "PyTorch 是 Meta 开源的深度学习框架，以动态计算图和易用性著称，广泛用于研究与生产。",
    "mysql": "MySQL 是一个开源关系型数据库管理系统，使用 SQL 语言，是 Web 应用中最常用的数据库之一。",
    "postgresql": "PostgreSQL 是一个开源对象关系型数据库，以功能强大、标准兼容和可扩展著称。",
    "mongodb": "MongoDB 是一个开源文档型 NoSQL 数据库，使用类似 JSON 的 BSON 格式存储数据。",
    "sqlite": "SQLite 是一个轻量级嵌入式关系型数据库，无需独立服务器，广泛用于移动应用和桌面软件。",
    "elasticsearch": "Elasticsearch 是一个基于 Lucene 的开源搜索引擎，支持全文检索、分析和近实时数据处理。",
    "clickhouse": "ClickHouse 是一个开源列式数据库，面向在线分析处理（OLAP），以高吞吐的查询性能著称。",
    "kafka": "Kafka 是 Apache 开源的分布式事件流平台，用于构建高吞吐量的实时数据管道和流应用。",
    "rabbitmq": "RabbitMQ 是一个开源消息中间件，基于 AMQP 协议，支持多种消息模式和可靠投递。",
    "zookeeper": "ZooKeeper 是 Apache 开源的分布式协调服务，用于配置管理、命名服务和分布式锁。",
    "nginx": "Nginx 是一个开源的高性能 Web 服务器，也可作为反向代理、负载均衡器和 HTTP 缓存使用。",
    "docker": "Docker 是一个开源的容器化平台，用于构建、分发和运行应用容器，提升交付和部署效率。",
    "kubernetes": "Kubernetes 是开源的容器编排平台，用于自动化部署、扩展和管理容器化应用。",
    "k8s": "Kubernetes（简称 K8s）是开源的容器编排平台，用于自动化部署、扩展和管理容器化应用。",
    "linux": "Linux 是一个开源的类 Unix 操作系统内核，广泛用于服务器、嵌入式设备和超级计算机。",
    "terraform": "Terraform 是 HashiCorp 开源的基础设施即代码工具，用声明式配置管理云资源。",
    "ansible": "Ansible 是一个开源的自动化运维工具，用于配置管理、应用部署和任务编排。",
    "jenkins": "Jenkins 是一个开源的持续集成与持续交付（CI/CD）工具，用于自动化构建、测试和部署。",
    "prometheus": "Prometheus 是一个开源的监控与告警系统，采用时序数据库存储指标数据。",
    "grafana": "Grafana 是一个开源的数据可视化平台，用于展示监控指标、日志和仪表盘。",
    "git": "Git 是一个开源分布式版本控制系统，用于跟踪代码变更和团队协作开发。",
    "github": "GitHub 是基于 Git 的代码托管与协作平台，提供仓库管理、问题跟踪和持续集成等功能。",
    "gitlab": "GitLab 是一个基于 Git 的完整 DevOps 平台，提供代码托管、CI/CD 和项目管理。",
    "maven": "Maven 是一个 Java 项目构建和依赖管理工具，通过 POM 文件统一管理项目配置。",
    "gradle": "Gradle 是一个通用的构建自动化工具，支持 Groovy 和 Kotlin DSL，广泛用于 Java 和 Android 项目。",
    "npm": "npm 是 Node.js 的包管理器，用于安装、管理和发布 JavaScript 依赖包。",
    "webpack": "Webpack 是一个 JavaScript 模块打包器，将项目资源打包成可发布的静态文件。",
    "vite": "Vite 是一个现代前端构建工具，基于原生 ES 模块，提供极快的开发服务器启动和热更新。",
    "vs code": "Visual Studio Code 是微软开发的免费开源代码编辑器，支持多种语言、调试和丰富插件。",
    "visual studio code": "Visual Studio Code 是微软开发的免费开源代码编辑器，支持多种语言、调试和丰富插件。",
    "intellij idea": "IntelliJ IDEA 是 JetBrains 开发的 Java 集成开发环境，以智能代码提示和重构能力著称。",
    "webstorm": "WebStorm 是 JetBrains 开发的前端开发 IDE，专为 JavaScript、TypeScript 和 Web 技术打造。",
    "pycharm": "PyCharm 是 JetBrains 开发的 Python 集成开发环境，提供调试、测试与虚拟环境管理。",
    "postman": "Postman 是一款 API 开发与调试工具，用于发送 HTTP 请求、编写测试和协作管理接口。",
    "figma": "Figma 是一款基于浏览器的协作式界面设计工具，支持实时协作、原型设计和组件复用。",
    "jira": "Jira 是 Atlassian 开发的项目管理与问题跟踪工具，广泛用于敏捷开发和团队协作。",
    "photoshop": "Adobe Photoshop 是 Adobe 开发的专业图像处理软件，广泛用于图片编辑、平面设计和数字绘画。",
    "adobe photoshop": "Adobe Photoshop 是 Adobe 开发的专业图像处理软件，广泛用于图片编辑、平面设计和数字绘画。",
    "illustrator": "Adobe Illustrator 是矢量图形设计软件，用于绘制标志、插图和排版等矢量作品。",
    "sketch": "Sketch 是一款 macOS 平台的界面设计工具，常用于移动应用和网页的 UI/UX 设计。",
    "blender": "Blender 是开源的三维创作套件，用于建模、动画、渲染和视频编辑。",
    "navicat": "Navicat 是一款数据库管理与开发工具，支持多种数据库的可视化操作、设计和维护。",
    "dbeaver": "DBeaver 是一款开源免费的通用数据库管理工具，支持关系型与 NoSQL 数据库。",
    "datagrip": "DataGrip 是 JetBrains 开发的数据库 IDE，支持 SQL 编辑、查询和数据库结构管理。",
    "wireshark": "Wireshark 是开源的网络协议分析器，用于捕获和分析网络流量。",
    "chrome": "Google Chrome 是谷歌开发的网页浏览器，以速度快、安全性好和支持丰富扩展著称。",
    "firefox": "Mozilla Firefox 是开源的网页浏览器，注重隐私保护、标准和用户定制。",
    "safari": "Safari 是苹果公司开发的网页浏览器，用于 macOS、iOS 等苹果平台。",
    "curl": "curl 是一个命令行工具，用于通过 URL 传输数据，支持多种网络协议。",
    "notion": "Notion 是一款集笔记、文档、知识库和项目管理于一体的协作工具。",
    "obsidian": "Obsidian 是一款基于本地 Markdown 文件的知识管理工具，支持双向链接和插件扩展。",
    "typora": "Typora 是一款轻量级的 Markdown 编辑器，支持所见即所得的写作体验。",
    "postcss": "PostCSS 是一个用 JavaScript 转换 CSS 的工具，通过插件实现自动补全、压缩等功能。",
    "eslint": "ESLint 是一个 JavaScript 代码检查工具，用于发现代码问题并统一编码规范。",
    "prettier": "Prettier 是一个代码格式化工具，自动统一代码风格，支持多种语言。",
    "playwright": "Playwright 是微软开源的浏览器自动化工具，用于端到端测试和网页抓取。",
}


@dataclass
class Candidate:
    term: str
    label: str
    note: str
    category: str
    source: str
    icon: str = ""
    icon_hint: str = ""
    icon_url: str = ""
    icon_from: str = ""


def log(*args: Any) -> None:
    print(*args, file=sys.stderr, flush=True)


def normalize_term(text: str) -> str:
    """与 TS 端 normalizeTech 一致：去首尾、合并空白、小写。"""
    text = (text or "").strip()
    text = re.sub(r"\s+", " ", text)
    return text.lower()


def clean_text(text: str, limit: int = 400) -> str:
    """去 HTML 标签、解码实体、压空白、截断，作为中文 note 简介。"""
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[:limit].rstrip() + "…"
    return text


def valid_term(term: str) -> bool:
    if not term or len(term) < 2 or len(term) > 80:
        return False
    if term.isdigit():
        return False
    if re.search(r"[\n\r\t]", term):
        return False
    return True


def parse_tech_lexicon(path: Path) -> dict[str, tuple[str, str]]:
    """从 tech-lexicon.ts 解析白名单：规范词 → (展示名, 分类)，跳过 concept 类。"""
    result: dict[str, tuple[str, str]] = {}
    if not path.exists():
        log(f"[warn] 找不到白名单文件 {path}，只用内置补充清单")
        return result
    category = ""
    for line in path.read_text(encoding="utf-8").splitlines():
        header = re.match(r"\s{2}(\w+):\s*\{", line)
        if header:
            category = header.group(1)
            continue
        if category not in CATEGORIES:
            continue
        for label in re.findall(r"'([^']+)'", line):
            label = label.strip()
            term = normalize_term(label)
            if term and valid_term(term) and term not in result:
                result[term] = (label, category)
    return result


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
        retry = Retry(total=4, backoff_factor=1.0,
                      status_forcelist=(429, 500, 502, 503, 504))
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
            resp = self.session.get(url, params=params, headers=headers, timeout=30)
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


def wiki_extracts_zh(client: Client, titles: list[str]) -> dict[str, str]:
    """批量取中文维基首段简介，返回 {查询标题: 中文简介}。

    必须用原始展示名（如 Spring Boot）查询，不能用小写规范词（spring boot）——
    MediaWiki 标题大小写敏感，小写会命中 "Spring boot" 而拿不到 langlink/extract。
    每次最多返回 20 条 extract，多余部分按 excontinue 翻页；重定向要映射回查询标题。
    """
    result: dict[str, str] = {}
    pending = list(dict.fromkeys(t for t in titles if t))
    for i in range(0, len(pending), 20):
        batch = pending[i:i + 20]
        params: dict[str, Any] = {
            "action": "query", "prop": "extracts", "titles": "|".join(batch),
            "exintro": "1", "explaintext": "1", "exlimit": "20",
            "redirects": "1", "format": "json", "formatversion": "2",
        }
        redirect_map: dict[str, str] = {}
        while True:
            data = client.get_json(WIKI_ZH_API, params, "wiki-zh-extracts")
            if not data:
                break
            query = data.get("query", {})
            for red in query.get("redirects", []):
                redirect_map[red.get("from", "")] = red.get("to", "")
            resolved: dict[str, str] = {}
            for page in query.get("pages", []):
                title = page.get("title", "")
                extract = clean_text(page.get("extract") or "")
                if title and extract:
                    resolved[normalize_term(title)] = extract
            for original in batch:
                override = ZH_TITLE_OVERRIDES.get(normalize_term(original), "")
                zh_title = override or redirect_map.get(original, original)
                note = resolved.get(normalize_term(zh_title)) or resolved.get(normalize_term(original))
                if note and original not in result:
                    result[original] = note
            if "continue" not in data:
                break
            params.update(data["continue"])
    return result


def zh_titles_from_en(client: Client, labels: list[str]) -> dict[str, str]:
    """中文维基没有直接条目时，用英文词条 langlinks 找对应中文标题。返回 {英文标题: 中文标题}。"""
    result: dict[str, str] = {}
    pending = list(dict.fromkeys(l for l in labels if l))
    for i in range(0, len(pending), 50):
        batch = pending[i:i + 50]
        params = {
            "action": "query", "prop": "langlinks", "titles": "|".join(batch),
            "lllang": "zh", "redirects": "1", "format": "json", "formatversion": "2",
        }
        data = client.get_json(WIKI_API, params, "wiki-en-langlinks")
        if not data:
            continue
        redirects = {r.get("from", ""): r.get("to", "") for r in data.get("query", {}).get("redirects", [])}
        for page in data.get("query", {}).get("pages", []):
            links = page.get("langlinks") or []
            zh_title = links[0].get("title") if links else ""
            if not zh_title:
                continue
            source_title = page.get("title", "")
            # 英文重定向（Rxjs → RxJS）也要映射回查询用的标题
            for original, target in redirects.items():
                if target == source_title:
                    result[original] = zh_title
            result[source_title] = zh_title
    return result


def load_existing_icons(db_path: Path) -> dict[str, str]:
    """只复用旧库里已有的图标（按规范词），不把旧词条并入新词表。"""
    result: dict[str, str] = {}
    if not db_path.exists():
        return result
    try:
        conn = sqlite3.connect(db_path)
        try:
            rows = conn.execute("SELECT term, COALESCE(icon, '') FROM terms")
        except sqlite3.OperationalError:
            conn.close()
            return result
        for term, icon in rows:
            if icon:
                result[normalize_term(term)] = icon
        conn.close()
    except Exception as exc:
        log(f"[warn] 读取旧库图标失败（将重新下载）：{exc}")
    return result


def build_candidates(client: Client) -> dict[str, Candidate]:
    """按白名单构造词条：名称与分类取自 tech-lexicon，简介一律中文。"""
    whitelist = parse_tech_lexicon(LEXICON_TS)
    for label, category in EXTRA_NAMES.items():
        term = normalize_term(label)
        if valid_term(term):
            whitelist.setdefault(term, (label, category))
    log(f"[whitelist] 命名实体白名单 {len(whitelist)} 条"
        f"（含补充 {len(EXTRA_NAMES)}），已排除 concept 概念类")

    # 规范词 → 原始展示名（Wikipedia 查询必须用原标签，大小写敏感）
    term_to_label = {term: label for term, (label, _) in whitelist.items()}

    # 中文简介优先级 1：内置中文
    notes: dict[str, str] = {}
    for term in whitelist:
        curated = CURATED_ZH_NOTES.get(term)
        if curated:
            notes[term] = curated

    # 中文简介优先级 2：中文维基百科
    need_wiki = [term for term in whitelist if term not in notes]
    log(f"[note] 内置中文简介 {len(notes)} 条，其余 {len(need_wiki)} 条查中文维基百科…")
    zh_notes = wiki_extracts_zh(client, [term_to_label[t] for t in need_wiki])
    label_to_terms: dict[str, list[str]] = {}
    for term in need_wiki:
        label_to_terms.setdefault(term_to_label[term], []).append(term)
    for label, note in zh_notes.items():
        for term in label_to_terms.get(label, []):
            notes.setdefault(term, note)
    log(f"[note] 中文维基命中 {sum(1 for t in need_wiki if t in notes)} 条")

    # 中文简介优先级 3：en→zh langlink 找到中文标题后再取简介
    still_missing = [term for term in whitelist if term not in notes]
    if still_missing:
        lang_titles = zh_titles_from_en(client, [term_to_label[t] for t in still_missing])
        zh_titles = [t for t in dict.fromkeys(lang_titles.values()) if valid_term(t)]
        via_lang = wiki_extracts_zh(client, zh_titles)
        # 中文标题 → 规范词 映射回（一个中文标题可能对应多个英文标签）
        en_to_terms: dict[str, list[str]] = {}
        for label, zh_title in lang_titles.items():
            for term in label_to_terms.get(label, []):
                en_to_terms.setdefault(zh_title, []).append(term)
            # 原标签可能不在 need_wiki 的 label_to_terms 里（重定向标题），兜底按小写匹配
            for term in still_missing:
                if normalize_term(term_to_label[term]) == normalize_term(label) and term not in en_to_terms.get(zh_title, []):
                    en_to_terms.setdefault(zh_title, []).append(term)
        for zh_title, note in via_lang.items():
            for term in en_to_terms.get(zh_title, []):
                notes.setdefault(term, note)
        log(f"[note] en→zh 跨语言链接补充 {sum(1 for t in still_missing if t in notes)} 条")

    # 中文简介优先级 4：分类中文模板（保证每条简介都是中文）
    candidates: dict[str, Candidate] = {}
    templated = 0
    templated_terms: list[str] = []
    for term, (label, category) in whitelist.items():
        note = notes.get(term)
        if not note:
            note = f"{label} 是一款常用的{CATEGORY_ZH.get(category, '技术')}。"
            templated += 1
            templated_terms.append(label)
        candidates[term] = Candidate(
            term=term, label=label, note=note, category=category,
            source="lexicon", icon_hint=label,
        )
    log(f"[note] 分类模板兜底 {templated} 条；中文简介覆盖率 "
        f"{(len(whitelist) - templated) * 100 // max(1, len(whitelist))}%")
    if templated_terms:
        log(f"[note] 模板兜底示例：{templated_terms[:40]}")

    # 为含空格的纯英文词条补连写别名（spring boot → springboot），方便匹配驼峰/连写形式
    extra: dict[str, Candidate] = {}
    for c in list(candidates.values()):
        if " " not in c.term or not re.fullmatch(r"[a-z0-9.+#/ -]+", c.term):
            continue
        compact = c.term.replace(" ", "")
        if len(compact) < 3 or compact in candidates or compact in extra:
            continue
        extra[compact] = Candidate(
            term=compact, label=compact, note=c.note, category=c.category,
            source="alias", icon=c.icon, icon_hint=c.icon_hint, icon_from=c.term,
        )
    candidates.update(extra)

    # 常用简称别名（idea → intellij idea）：继承主词简介/分类/图标
    for short, canonical in SHORT_ALIASES.items():
        parent = candidates.get(canonical)
        if parent and short not in candidates:
            candidates[short] = Candidate(
                term=short, label=short, note=parent.note, category=parent.category,
                source="alias", icon=parent.icon, icon_hint=parent.icon_hint,
                icon_from=canonical,
            )
    return candidates


# ------------------------------- 图标采集 -------------------------------

def icon_slug(text: str) -> str:
    """Simple Icons 官方 slug：特殊符号转单词再去杂字符。"""
    s = (text or "").lower().replace("+", "plus").replace(".", "dot").replace("#", "sharp")
    return re.sub(r"[^a-z0-9]", "", s)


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
        if not raw or len(raw) > self.max_bytes:
            if raw:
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
    """按标题复用历史 pageimages 缓存，返回 (有图标题→URL, 已查询过的标题集合)。"""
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
        allowed = {"pageid", "ns", "title", "thumbnail", "pageimage", "original",
                   "missing", "contentmodel", "pagelanguage", "pagelanguagehtmlcode",
                   "pagelanguagedir", "touched", "lastrevid", "length"}
        if any(not isinstance(p, dict) or not set(p) <= allowed for p in pages):
            continue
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
        for red in query.get("redirects") or []:
            frm, to = red.get("from"), red.get("to")
            if frm and to and to in batch_thumbs:
                thumbs[frm] = batch_thumbs[to]
                queried.add(frm)
    return thumbs, queried


def wiki_pageimage_map(client: Client, titles: list[str], size: int) -> dict[str, str]:
    """批量查中文/英文维基词条缩略图，返回 {标题: 图片 URL}（含历史缓存命中）。"""
    result, queried = cached_wiki_thumbnails(client.cache_dir)
    pending = [t for t in titles if t not in queried]
    log(f"  [icons] 缩略图缓存命中 {len(titles) - len(pending)}/{len(titles)}，待查 {len(pending)} 个")
    for api in (WIKI_ZH_API, WIKI_API):
        todo = [t for t in pending if t not in result]
        for i in range(0, len(todo), 50):
            batch = todo[i:i + 50]
            params = {
                "action": "query", "prop": "pageimages", "piprop": "thumbnail",
                "pithumbsize": str(size), "redirects": "1", "titles": "|".join(batch),
                "format": "json", "formatversion": "2",
            }
            data = client.get_json(api, params, "wiki-pageimages")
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
    """给词条附上 base64 图标：已有图标 → Simple Icons → Wikipedia 缩略图。"""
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
    wiki_titles: dict[str, list[str]] = {}       # 精确标题 → 多个 term
    for c in merged.values():
        if c.icon or c.source == "alias":
            continue  # 已有图标或别名（稍后继承主词）
        keys = [icon_slug(x) for x in (c.icon_hint, c.label, c.term) if x]
        matched = next((slug_index[k] for k in keys if k in slug_index), "")
        if matched:
            tasks[c.term] = (SIMPLE_ICONS_ICON_URL.format(slug=matched), "simple-icons")
        else:
            hint = ZH_TITLE_OVERRIDES.get(c.term, c.icon_hint or c.label)
            terms = wiki_titles.setdefault(hint, [])
            if c.term not in terms:
                terms.append(c.term)

    if wiki_titles:
        log(f"[icons] 查询 Wikipedia 缩略图：{len(wiki_titles)} 个标题…")
        hint_index: dict[str, list[str]] = {}
        for hint in wiki_titles:
            hint_index.setdefault(icon_slug(hint), []).append(hint)
        for title, url in wiki_pageimage_map(client, list(wiki_titles), args.icon_size).items():
            hints = list(dict.fromkeys([title] + hint_index.get(icon_slug(title), [])))
            for hint in hints:
                for term in wiki_titles.get(hint, []):
                    if term not in tasks:
                        tasks[term] = (url, "wikipedia")

    selected = list(tasks.items())[:args.icon_limit]
    log(f"[icons] 待下载 {len(selected)} 个图标（{args.icon_workers} 并发），每 100 个打印进度…")
    by_source: dict[str, int] = {}
    done = ok = 0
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

    # 连写别名继承主词图标（springboot ← spring boot）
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
            "source": "tech-lexicon whitelist (named entities) + zh Wikipedia notes",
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

    backup = output.with_suffix(".db.bak")
    if output.exists():
        backup.write_bytes(output.read_bytes())
    tmp.replace(output)
    log(f"[write] 已覆盖生成 {output}（备份：{backup}）")
    log(f"[write] 版本 {version}，词条 {count} 条（含图标 {meta['icon_count']} 条），完整性 {integrity}")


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


def main() -> None:
    parser = argparse.ArgumentParser(description="采命名实体技术词典，重新生成系统词典库")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="输出词典库路径")
    parser.add_argument("--version", default="", help="版本号，默认在现有版本上 +1")
    parser.add_argument("--cache-ttl", type=int, default=86400, help="缓存有效期秒（默认 1 天）")
    parser.add_argument("--min-interval", type=float, default=0.2, help="同域名请求最小间隔秒")
    parser.add_argument("--no-cache", action="store_true", help="禁用缓存")
    parser.add_argument("--dry-run", action="store_true", help="只统计不写库（不下载图标）")
    parser.add_argument("--no-icons", action="store_true", help="不采集新图标（旧库已有图标仍保留）")
    parser.add_argument("--icon-limit", type=int, default=3000, help="最多为多少个词附图标（默认 3000）")
    parser.add_argument("--icon-size", type=int, default=96, help="Wikipedia 图标边长（默认 96）")
    parser.add_argument("--icon-max-bytes", type=int, default=12000, help="单个图标最大字节数")
    parser.add_argument("--icon-workers", type=int, default=8, help="图标下载并发数（默认 8）")
    parser.add_argument("--icon-timeout", type=int, default=15, help="单个图标下载超时秒")
    parser.add_argument("--icon-cache-ttl", type=int, default=2592000, help="图标缓存有效期秒（默认 30 天）")
    args = parser.parse_args()

    log(f"[start] 白名单驱动采集（只收框架/开源项目/著名软件，简介中文），输出={args.db}，dry-run={args.dry_run}")

    client = Client(DEFAULT_CACHE, args.no_cache, args.cache_ttl, args.min_interval)
    candidates = build_candidates(client)

    # 复用旧库图标（只取图标，不并入旧词条）
    old_icons = load_existing_icons(args.db)
    reused = 0
    for term, c in candidates.items():
        icon = old_icons.get(term)
        if not icon and c.icon_from:
            icon = old_icons.get(c.icon_from)
        if icon:
            c.icon = icon
            reused += 1
    log(f"[icons] 复用旧库图标 {reused} 条")

    by_cat: dict[str, int] = {}
    by_src: dict[str, int] = {}
    for c in candidates.values():
        by_cat[c.category] = by_cat.get(c.category, 0) + 1
        by_src[c.source] = by_src.get(c.source, 0) + 1

    log("")
    log(f"[summary] 白名单词条 {len(candidates)} 条（含连写别名）")
    log(f"[summary] 分类分布：{by_cat}")
    log(f"[summary] 来源分布：{by_src}")
    samples = [c for c in candidates.values() if c.source != "alias"][:12]
    for c in samples:
        log(f"  · {c.term} [{c.category}] — {c.note[:60]}")

    if args.dry_run:
        log("[dry-run] 未下载图标、未写入数据库")
        return

    if not args.no_icons:
        icon_ttl = 0 if args.no_cache else args.icon_cache_ttl
        by_icon = attach_icons(candidates, client, args, DEFAULT_CACHE / "icons", icon_ttl)
        log(f"[summary] 新采图标：{sum(by_icon.values())} 条，来源分布：{by_icon}")
    log(f"[summary] 词条图标总数：{sum(1 for c in candidates.values() if c.icon)}")

    if args.version:
        version = args.version
    else:
        try:
            version = str(int(read_meta(args.db).get("version", "11")) + 1)
        except (ValueError, TypeError):
            version = "12"

    build_db(candidates, args.db, version, by_src)


if __name__ == "__main__":
    main()
