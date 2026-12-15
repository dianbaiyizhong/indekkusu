/**
 * 已知技术 / 软件专名库。
 *
 * 术语字典只收关键技术、软件、平台与协议这类专有名称（MySQL / Java / WebStorm …），
 * 不按词频随便分词。core 与 extra 合起来构成**系统词典**的内容，随应用版本升级同步；
 * 用户自己维护的是另一本独立的用户词典（见 db.ts / terms.ts），升级不会覆盖它。
 */
import type { TermCategory } from '../shared/types'

interface LexiconGroup { core: string[]; extra: string[] }

export const TECH_LEXICON: Record<Exclude<TermCategory, 'other'>, LexiconGroup> = {
  language: {
    core: [
      'Java', 'Python', 'JavaScript', 'TypeScript', 'Go', 'Golang', 'Rust', 'Kotlin', 'Swift',
      'C++', 'C#', 'PHP', 'Ruby', 'Scala', 'Dart', 'Lua', 'Shell', 'SQL', 'HTML', 'CSS', 'Node.js',
    ],
    extra: [
      'C', 'Objective-C', 'Perl', 'R', 'MATLAB', 'Julia', 'Groovy', 'Clojure', 'Haskell',
      'Erlang', 'Elixir', 'F#', 'VB.NET', 'Assembly', 'Bash', 'PowerShell', 'Zig', 'Deno',
      'CoffeeScript', 'Solidity', 'VBA', 'Fortran', 'COBOL', 'Ada', 'Crystal', 'Nim', 'OCaml',
      'WebAssembly', 'WASM', 'PL/SQL', 'T-SQL', 'GraphQL',
    ],
  },
  framework: {
    core: [
      'Spring Boot', 'Spring', 'React', 'Vue', 'Angular', 'Django', 'Flask', 'Express', 'NestJS',
      'Next.js', 'Electron', 'Flutter', 'Hadoop', 'Spark', 'Flink', 'TensorFlow', 'PyTorch',
      'MyBatis', 'Dubbo', 'gRPC', '.NET', 'FastAPI', 'Tailwind CSS', 'shadcn/ui',
    ],
    extra: [
      'Spring Cloud', 'Spring MVC', 'Hibernate', 'Quarkus', 'Micronaut', 'Vert.x', 'Struts',
      'Nuxt', 'Svelte', 'SvelteKit', 'Astro', 'Remix', 'Gatsby', 'Vite', 'Redux', 'Vuex',
      'Pinia', 'MobX', 'RxJS', 'jQuery', 'Bootstrap', 'Ant Design', 'Element Plus', 'Material UI',
      'Radix UI', 'Headless UI', 'Koa', 'Hapi', 'Fastify', 'Tornado', 'Sanic', 'Celery',
      'Rails', 'Ruby on Rails', 'Laravel', 'Symfony', 'ASP.NET', 'Blazor', 'Gin', 'Echo',
      'Beego', 'Actix', 'Rocket', 'Axum', 'Ktor', 'Vapor', 'Qt', 'Unity', 'Unreal Engine',
      'React Native', 'Ionic', 'Xamarin', 'Tauri', 'Capacitor', 'Three.js', 'D3.js',
      'MapReduce', 'HBase', 'Hive', 'Presto', 'Trino', 'Airflow', 'DolphinScheduler',
      'Beam', 'Storm', 'Samza', 'Keras', 'JAX', 'ONNX', 'OpenCV', 'Pandas', 'NumPy',
      'Scikit-learn', 'Hugging Face', 'LangChain', 'LlamaIndex', 'Ollama', 'VLLM',
      'JUnit', 'Vitest', 'Jest', 'Mocha', 'Cypress', 'Pytest', 'JUnit5', 'TestNG',
    ],
  },
  database: {
    core: [
      'MySQL', 'PostgreSQL', 'MongoDB', 'Redis', 'SQLite', 'Oracle', 'ClickHouse', 'Cassandra',
      'Elasticsearch', 'TiDB', 'HBase', 'Neo4j', 'InfluxDB', 'MariaDB', 'sql.js', 'LevelDB',
    ],
    extra: [
      'SQL Server', 'MSSQL', 'DB2', 'Sybase', 'Teradata', 'Greenplum', 'OceanBase', 'PolarDB',
      'GaussDB', 'Dameng', 'Kingbase', 'CockroachDB', 'YugabyteDB', 'ScyllaDB', 'DynamoDB',
      'Firebase', 'Firestore', 'CouchDB', 'Couchbase', 'RethinkDB', 'ArangoDB', 'Milvus',
      'Pinecone', 'Weaviate', 'Qdrant', 'Chroma', 'Faiss', 'OpenSearch', 'Solr', 'Lucene',
      'Meilisearch', 'Typesense', 'MiniSearch', 'DuckDB', 'Apache Druid', 'TimescaleDB',
      'QuestDB', 'VictoriaMetrics', 'RocksDB', 'Badger', 'Tarantool', 'MemSQL', 'SingleStore',
      'Snowflake', 'BigQuery', 'Redshift', 'Databricks', 'H2', 'Derby', 'HyperSQL',
    ],
  },
  middleware: {
    core: [
      'Kafka', 'RabbitMQ', 'RocketMQ', 'ZooKeeper', 'Nacos', 'etcd', 'Consul', 'Pulsar',
      'ActiveMQ', 'Memcached', 'Nginx', 'Envoy',
    ],
    extra: [
      'Apache Kafka', 'Rabbit MQ', 'ZeroMQ', 'NATS', 'MQTT', 'EMQX', 'HiveMQ', 'KubeMQ',
      'Redis Streams', 'Celery Beat', 'XXL-JOB', 'Quartz', 'Elastic Job', 'Sentinel',
      'Hystrix', 'Resilience4j', 'Seata', 'Dubbo', 'Tars', 'Thrift', 'Protobuf', 'Avro',
      'Apache APISIX', 'Kong', 'Traefik', 'HAProxy', 'LVS', 'Istio', 'Linkerd', 'Cilium',
      'OpenFeign', 'Ribbon', 'Zuul', 'Spring Cloud Gateway', 'BFF',
    ],
  },
  infra: {
    core: [
      'Docker', 'Kubernetes', 'K8s', 'Linux', 'AWS', 'Azure', 'GCP', 'Terraform', 'Ansible',
      'Jenkins', 'Prometheus', 'Grafana', 'OpenStack', 'CI/CD', 'CDN', 'OpenTelemetry',
    ],
    extra: [
      'Podman', 'containerd', 'CRI-O', 'Docker Compose', 'Docker Swarm', 'Helm', 'Kustomize',
      'Argo CD', 'Flux CD', 'Rancher', 'K3s', 'Minikube', 'Kind', 'Nomad', 'Mesos',
      'VMware', 'vSphere', 'VirtualBox', 'KVM', 'QEMU', 'Proxmox', 'Xen',
      'Ubuntu', 'CentOS', 'Debian', 'Fedora', 'Red Hat', 'RHEL', 'Alpine', 'Arch Linux',
      'macOS', 'Windows', 'Unix', 'FreeBSD', 'OpenWrt', 'Android', 'iOS',
      'GitHub Actions', 'GitLab CI', 'CircleCI', 'Travis CI', 'TeamCity', 'Bamboo', 'Argo Workflows',
      'Puppet', 'Chef', 'SaltStack', 'Vagrant', 'Packer', 'Consul', 'Vault',
      'ELK', 'Loki', 'Fluentd', 'Filebeat', 'Logstash', 'Kibana', 'Jaeger', 'Zipkin',
      'Sentry', 'Datadog', 'New Relic', 'Zabbix', 'Nagios', 'CloudWatch',
      '阿里云', '腾讯云', '华为云', '百度云', '火山引擎', 'Cloudflare', 'DigitalOcean',
      'Heroku', 'Vercel', 'Netlify', 'Supabase', 'Firebase', 'Render', 'Fly.io',
      'Nginx Ingress', 'Service Mesh', 'Serverless', 'FaaS', 'IaaS', 'PaaS', 'SaaS',
    ],
  },
  tool: {
    core: [
      'Git', 'GitHub', 'GitLab', 'Maven', 'Gradle', 'npm', 'yarn', 'pnpm', 'Webpack', 'Vite',
      'VS Code', 'IntelliJ IDEA', 'Postman', 'Figma', 'Jira', 'MiniSearch', 'ECharts',
      'ESLint', 'Prettier', 'Playwright',
    ],
    extra: [
      'WebStorm', 'PyCharm', 'DataGrip', 'GoLand', 'PhpStorm', 'CLion', 'Rider', 'AppCode',
      'RubyMine', 'Android Studio', 'Xcode', 'Visual Studio', 'Eclipse', 'NetBeans',
      'Sublime Text', 'Atom', 'Vim', 'Neovim', 'Emacs', 'Cursor', 'Zed', 'Nova', 'TextMate',
      'Navicat', 'DBeaver', 'TablePlus', 'SQLyog', 'HeidiSQL', 'Sequel Pro', 'MongoDB Compass',
      'RedisInsight', 'Toad', 'PL/SQL Developer',
      'Chrome', 'Chrome DevTools', 'Firefox', 'Safari', 'Edge', 'Postman', 'Insomnia',
      'Apifox', 'YApi', 'Swagger', 'Charles', 'Fiddler', 'Wireshark', 'curl', 'httpie',
      'SourceTree', 'TortoiseGit', 'Beyond Compare', 'WinMerge', 'Meld',
      'Jenkins', 'SonarQube', 'Snyk', 'Dependabot', 'Renovate', 'Codecov',
      'Notion', 'Obsidian', 'Typora', 'MarkText', 'Confluence', 'Trello', 'Asana', 'Slack',
      'Teams', 'Discord', 'Zoom', 'Tencent Meeting', 'Feishu', 'Lark', 'DingTalk',
      'Photoshop', 'Illustrator', 'Sketch', 'Axure', 'Canva', 'Blender', 'After Effects',
      'Premiere', 'Final Cut Pro', 'DaVinci Resolve', 'Cinema 4D',
      'Babel', 'Rollup', 'esbuild', 'SWC', 'Turbopack', 'Parcel', 'Snowpack', 'Gulp',
      'Grunt', 'Biome', 'Stylelint', 'Husky', 'lint-staged', 'Commitlint', 'Storybook',
      'Puppeteer', 'Selenium', 'Appium', 'k6', 'JMeter', 'Locust', 'PostCSS',
      'Homebrew', 'Chocolatey', 'Scoop', 'nvm', 'pyenv', 'SDKMAN', 'asdf', 'iTerm2',
      'Warp', 'Alacritty', 'tmux', 'Oh My Zsh', 'Raycast', 'Alfred',
    ],
  },
  concept: {
    core: [
      '微服务', '分布式', '容器化', '消息队列', '负载均衡', '缓存', '倒排索引', '分词',
      '向量数据库', '大模型', '检索增强', '知识库', '数据中台', '高并发', '高可用',
      '熔断', '限流', '灰度发布', '服务网格', '搜索引擎', '流式输出', '引用溯源',
      'function calling', 'RAG', 'API', 'SDK', 'RESTful', 'OAuth', 'JWT', 'WebSocket',
    ],
    extra: [
      '中间件', '主从复制', '分库分表', '读写分离', '一致性哈希', 'CAP 定理', '最终一致性',
      '两阶段提交', 'MVCC', 'B+ 树', 'LSM Tree', 'WAL', '事务', 'ACID', '索引',
      '布隆过滤器', '倒排列表', 'TF-IDF', 'BM25', '向量检索', 'Embedding', '余弦相似度',
      'Transformer', 'Attention', 'LLM', 'Prompt', 'Fine-tuning', 'LoRA', 'Agent', 'MCP',
      'A2A', 'CoT', 'Tool Use', 'Token', '上下文窗口', '幻觉', '温度系数',
      'DevOps', 'GitOps', 'SRE', '可观测性', '链路追踪', '指标', '日志', '告警',
      '蓝绿部署', '金丝雀发布', '滚动更新', '弹性伸缩', '混沌工程', '故障转移', '灾备',
      'RBAC', 'SSO', 'LDAP', 'SAML', 'OpenID Connect', 'TLS', 'HTTPS', 'DNS', 'TCP/IP',
      'HTTP/2', 'HTTP/3', 'QUIC', 'gRPC', 'GraphQL', 'Webhook', 'SSE', 'CDN', 'RPC',
      'ETL', 'OLAP', 'OLTP', '数据湖', '数据仓库', '数仓分层', '湖仓一体', 'CDC',
      '事件溯源', 'CQRS', 'DDD', '领域驱动设计', '响应式编程', '协程', 'Actor 模型',
      '函数式编程', '依赖注入', 'AOP', 'IOC', 'ORM', 'MVC', 'MVVM', '单向数据流',
      'JIT', 'AOT', '垃圾回收', 'GC', '内存泄漏', '死锁', '协程', '线程池',
    ],
  },
}

/** 规范化匹配词：小写、折叠空白、去首尾空白 */
export function normalizeTech(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}

interface KnownTech { label: string; category: TermCategory }

/** 规范化词 → 展示名 + 类别 */
export const KNOWN_TECH: Map<string, KnownTech> = (() => {
  const map = new Map<string, KnownTech>()
  for (const [category, group] of Object.entries(TECH_LEXICON) as [TermCategory, LexiconGroup][]) {
    for (const label of [...group.core, ...group.extra]) {
      const term = normalizeTech(label)
      if (!term) continue
      if (!map.has(term)) map.set(term, { label, category })
    }
  }
  return map
})()

/** 核心子集：旧库迁移时用于判定词条归属，也是系统词典的主干 */
export const CORE_TECH: Array<{ term: string; label: string; category: TermCategory }> =
  (Object.entries(TECH_LEXICON) as [TermCategory, LexiconGroup][]).flatMap(([category, group]) =>
    group.core.map((label) => ({ term: normalizeTech(label), label, category })))

/** 已知专名的类别；未命中返回 null，交给规则兜底 */
export function techCategory(term: string): TermCategory | null {
  return KNOWN_TECH.get(normalizeTech(term))?.category ?? null
}
