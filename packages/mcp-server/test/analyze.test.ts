import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, test } from "vitest";

const script = fileURLToPath(new URL("../src/analyze.py", import.meta.url));
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "analyze-")); });
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

interface Result {
  files: number;
  skipped: { path: string; reason: string }[];
  defs: { id: string; kind: string; path: string; line: number; parent: string | null }[];
  calls: { source: string; target: string; guessed: boolean }[];
  ambiguous: Record<string, number>;
}
async function run(files: Record<string, string>, root = "."): Promise<Result> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  const { stdout, stderr } = await promisify(execFile)("python", ["-I", script, join(dir, root)], { timeout: 4_000 });
  expect(stderr).toBe("");
  return JSON.parse(stdout);
}
const edges = ({ calls }: Result) => calls.map((c) => `${c.source} -> ${c.target}${c.guessed ? "?" : ""}`).sort();
const ids = ({ defs }: Result) => defs.map((d) => d.id).sort();

test("import한 함수와 모듈의 함수는 확정이다", async () => {
  const result = await run({
    "pkg/__init__.py": "",
    "pkg/a.py": "from .b import save as s\nfrom . import b\nimport pkg.b\ndef run():\n    s()\n    b.load()\n    pkg.b.drop()\n",
    "pkg/b.py": "def save(): pass\ndef load(): pass\ndef drop(): pass\n",
  });
  expect(edges(result)).toEqual(["pkg/a.py::run -> pkg/b.py::drop", "pkg/a.py::run -> pkg/b.py::load", "pkg/a.py::run -> pkg/b.py::save"]);
  expect(result.files).toBe(3);
  expect(result.defs).toContainEqual({ id: "pkg/b.py::load", kind: "function", path: "pkg/b.py", line: 2, parent: null });
});

test("다시 내보낸 이름과 별표 import를 따라간다", async () => {
  expect(edges(await run({
    "pkg/__init__.py": "from .core import go\nfrom .more import *\n",
    "pkg/core.py": "def go(): pass\n",
    "pkg/more.py": "from . import more\ndef extra(): pass\n",
    "main.py": "from pkg import go, extra\ndef run():\n    go()\n    extra()\n",
  }))).toEqual(["main.py::run -> pkg/core.py::go", "main.py::run -> pkg/more.py::extra"]);
});

test("src 구조, 같은 폴더의 스크립트, 패키지 자체를 지정한 경우의 import를 찾는다", async () => {
  const files = {
    "src/app/__init__.py": "",
    "src/app/a.py": "from app.b import f\nimport subprocess\ndef run():\n    f()\n    subprocess.call()\n",
    "src/app/b.py": "def f(): pass\n",
    "src/app/subprocess.py": "def call(): pass\n",
    "tools/x.py": "import helper\ndef run(): helper.h()\n",
    "tools/helper.py": "def h(): pass\n",
  };
  expect(edges(await run(files))).toEqual(["src/app/a.py::run -> src/app/b.py::f", "tools/x.py::run -> tools/helper.py::h"]);
  expect(edges(await run({}, "src/app"))).toEqual(["a.py::run -> b.py::f"]);
});

test.each([["패키지", { "repo/pkg/__init__.py": "", "repo/pkg/sub/__init__.py": "def top(): pass\n" }], ["__init__.py가 없는 폴더", {}]])("하위 폴더만 분석해도 상위부터 적은 절대 경로 import를 찾는다: %s", async (_, inits: Record<string, string>) => {
  const packaged = Object.keys(inits).length > 0;
  const result = await run({
    ...inits,
    "repo/pkg/sub/auth.py": "def login(): pass\n",
    "repo/pkg/sub/use.py": `from pkg.sub.auth import login\nimport pkg.sub.auth\nfrom pkg.other import login as other\n${packaged ? "from pkg.sub import top\n" : ""}def one(): login()\ndef two(): pkg.sub.auth.login()\ndef three(): other()\n${packaged ? "def four(): top()\n" : ""}`,
  }, "repo/pkg/sub");
  expect(edges(result)).toEqual([...(packaged ? ["use.py::four -> __init__.py::top"] : []), "use.py::one -> auth.py::login", "use.py::two -> auth.py::login"]);
});

test("self와 super는 다른 파일의 부모 클래스까지 찾는다", async () => {
  expect(edges(await run({
    "base.py": "class Base:\n    def save(self): pass\n    def close(self): pass\n",
    "child.py": "import base\nclass Child(base.Base):\n    def close(self): pass\n    def run(self):\n        self.save()\n        super().close()\n",
    "loop.py": "class A(B): pass\nclass B(A):\n    def go(self): super().nothing()\n",
  }))).toEqual(["child.py::Child.run -> base.py::Base.close", "child.py::Child.run -> base.py::Base.save"]);
});

test("저장소 밖의 부모를 부르는 super는 외부 호출이다", async () => {
  const result = await run({ "a.py": "class A(dict):\n    def __init__(self): super().__init__()\nclass B:\n    def __init__(self): pass\nclass C:\n    def __init__(self): pass\n" });
  expect([edges(result), result.ambiguous]).toEqual([[], {}]);
});

test("클래스 생성은 직접 정의한 __init__이나 클래스로 이어진다", async () => {
  expect(edges(await run({ "a.py": "class A:\n    def __init__(self): pass\nclass B(A): pass\ndef run():\n    A()\n    B()\n" })))
    .toEqual(["a.py::run -> a.py::A.__init__", "a.py::run -> a.py::B"]);
});

test("대상을 모르는 메서드는 후보가 하나면 추정, 여럿이면 모호하다", async () => {
  const result = await run({
    "a.py": "class A:\n    def only(self): pass\n    def many(self): pass\nclass B:\n    def many(self): pass\n",
    "b.py": "def run(x):\n    x.only()\n    x.many()\n    x.y[0].many()\n",
  });
  expect(edges(result)).toEqual(["b.py::run -> a.py::A.only?"]);
  expect(result.ambiguous).toEqual({ "a.py::A.many": 2, "a.py::B.many": 2 });
});

test("외부 모듈, 내장 함수, 리터럴의 메서드는 이름이 같아도 연결하지 않는다", async () => {
  const result = await run({ "a.py": "import os\nimport numpy as np\nclass A:\n    def getcwd(self): pass\n    def join(self): pass\n    def sum(self): pass\ndef run():\n    os.getcwd()\n    print()\n    ', '.join([])\n    np.array([]).sum()\n" });
  expect([edges(result), result.ambiguous]).toEqual([[], {}]);
});

test("매개변수와 지역 변수가 가린 함수로는 연결하지 않는다", async () => {
  expect(edges(await run({
    "a.py": "import b\ndef load(): pass\ndef one(load): load()\ndef two():\n    load = 1\n    load()\ndef three():\n    return (lambda load: load())(1)\ndef four(b): b.f()\ndef five():\n    global load\n    load = 1\n    load()\n",
    "b.py": "def f(): pass\n",
  }))).toEqual(["a.py::five -> a.py::load"]);
});

test("컴프리헨션의 변수는 그 안에서만 바깥의 같은 이름을 가린다", async () => {
  expect(edges(await run({ "a.py": [
    "def f(): pass",
    "def after(xs):\n    [f for f in xs]\n    f()",
    "def inside(xs): return [f() for f in xs], {f() for f in xs}, {f(): 1 for f in xs}, list(f() for x in xs for f in x if f())",
    "def first(): return [f for f in f()]",
    "def walrus(xs):\n    [(f := x) for x in xs]\n    f()",
    "[f() for f in []]",
  ].join("\n") }))).toEqual(["a.py::after -> a.py::f", "a.py::first -> a.py::f"]);
});

test("같은 이름을 여러 번 정의해도 하나로 합친다", async () => {
  const result = await run({ "a.py": "import sys\nif sys.argv:\n    def f(): pass\nelse:\n    def f(): g()\ndef g(): pass\nclass A:\n    @property\n    def x(self): pass\n    @x.setter\n    def x(self, v): g()\n" });
  expect(ids(result)).toEqual(["a.py::A", "a.py::A.x", "a.py::f", "a.py::g"]);
  expect(edges(result)).toEqual(["a.py::A.x -> a.py::g", "a.py::f -> a.py::g"]);
});

test("파일을 불러올 때의 호출은 <module>에서 나간다", async () => {
  const f = "def f(): pass\n";
  const result = await run({
    "top.py": `${f}f()\n`, "body.py": `${f}class A:\n    x = f()\n`, "deco.py": `${f}@f\ndef g(): pass\n`,
    "arg.py": `${f}def g(x=f()): pass\n`, "none.py": `${f}print()\n`,
  });
  expect(edges(result)).toEqual(["arg", "body", "deco", "top"].map((m) => `${m}.py::<module> -> ${m}.py::f`));
  expect(result.defs.filter((d) => d.kind === "module").map((d) => d.path).sort()).toEqual(["arg.py", "body.py", "deco.py", "top.py"]);
});

test("중첩 함수의 호출은 바깥 함수에 합친다", async () => {
  const result = await run({ "a.py": "def f(): pass\ndef outer():\n    def inner(): f()\n    inner()\n" });
  expect(edges(result)).toEqual(["a.py::outer -> a.py::f"]);
  expect(ids(result)).toEqual(["a.py::f", "a.py::outer"]);
});

test("같은 호출은 하나로 합치고 확정이 추정보다 앞선다", async () => {
  expect(edges(await run({ "a.py": "class A:\n    def go(self): pass\n    def run(self, x):\n        x.go()\n        self.go()\n        self.go()\n        self.run(x)\n" })))
    .toEqual(["a.py::A.run -> a.py::A.go"]);
});

test("읽지 못한 파일은 알리고, 가상 환경과 숨은 폴더는 건너뛴다", async () => {
  const result = await run({
    "ok.py": "def f(): pass\n", "bad.py": "def (:\n", "null.py": "x = 1\0\n", ".hidden/a.py": "", "node_modules/a.py": "",
    "myenv/pyvenv.cfg": "", "myenv/lib/a.py": "",
  });
  expect(result.files).toBe(1);
  expect(result.skipped).toEqual([{ path: "bad.py", reason: expect.any(String) }, { path: "null.py", reason: expect.any(String) }]);
});

test("대상 코드를 실행하지 않는다", async () => {
  const ran = join(dir, "ran.txt");
  await run({ "a.py": `open(${JSON.stringify(ran)}, "w")\n` });
  await expect(access(ran)).rejects.toThrow();
});

test("저장소 안에서 가져온 변수의 메서드는 외부가 아니라 추정이다", async () => {
  expect(edges(await run({
    "state.py": "class DB:\n    def save(self): pass\ndb = DB()\n",
    "a.py": "import state\nfrom state import db\ndef one(): db.save()\ndef two(): state.db.save()\n",
  })).filter((e) => e.startsWith("a.py"))).toEqual(["a.py::one -> state.py::DB.save?", "a.py::two -> state.py::DB.save?"]);
});

test("내장 타입에도 있는 메서드는 후보가 하나여도 추정하지 않고 모호로 센다", async () => {
  const result = await run({ "a.py": "class Header:\n    def append(self): pass\n    def fold(self): pass\ndef run(x):\n    x.append(1)\n    x.fold()\n" });
  expect(edges(result)).toEqual(["a.py::run -> a.py::Header.fold?"]);
  expect(result.ambiguous).toEqual({ "a.py::Header.append": 1 });
});

test("하위 모듈과 같은 이름으로 내보낸 값이 있어도 나머지 호출을 잃지 않는다", async () => {
  const result = await run({
    "pkg/__init__.py": "from .app import app\n", "pkg/app.py": "app = Flask(__name__)\n",
    "pkg/views.py": "from pkg import app\ndef helper(): pass\n@app.route('/')\ndef index(): return helper()\ndef other(): index()\n",
  });
  expect(edges(result)).toEqual(["pkg/views.py::index -> pkg/views.py::helper", "pkg/views.py::other -> pkg/views.py::index"]);
  expect(result.skipped).toEqual([]);
});

test("함수 안의 import는 그 함수에서만, 바깥의 같은 이름보다 먼저 쓰인다", async () => {
  expect(edges(await run({
    "a.py": "def main(): pass\n", "b.py": "def main(): pass\ndef run(): pass\n",
    "cli.py": "def load(): pass\ndef cmd_a():\n    from a import main\n    main()\ndef cmd_b():\n    from b import main\n    main()\ndef run():\n    from b import run\n    run()\ndef other():\n    from json import load\n    load()\n",
  }))).toEqual(["cli.py::cmd_a -> a.py::main", "cli.py::cmd_b -> b.py::main", "cli.py::run -> b.py::run"]);
});

test("match로 받은 이름도 지역 변수다", async () => {
  expect(edges(await run({ "a.py": "def run(): pass\ndef one(x):\n    match x:\n        case {'f': run}: run()\ndef two(x):\n    match x:\n        case [*run]: run()\ndef three(x):\n    match x:\n        case {**run}: run()\n" }))).toEqual([]);
});

test("같은 이름의 함수와 클래스가 있으면 클래스로 합친다", async () => {
  const result = await run({ "a.py": "import sys\nif sys.argv:\n    def Timer(n): return None\nelse:\n    class Timer:\n        def start(self): self.reset()\n        def reset(self): pass\n" });
  expect(result.defs.map((d) => [d.id, d.kind])).toEqual([["a.py::Timer", "class"], ["a.py::Timer.start", "function"], ["a.py::Timer.reset", "function"]]);
  expect(edges(result)).toEqual(["a.py::Timer.start -> a.py::Timer.reset"]);
});

test("서로를 별표로 import하는 파일이 많아도 바로 끝난다", async () => {
  const names = Array.from({ length: 14 }, (_, i) => `m${i}`);
  const files = Object.fromEntries(names.map((name) => [`${name}.py`, `${names.filter((n) => n !== name).map((n) => `from ${n} import *\n`).join("")}print(1)\n`]));
  expect(edges(await run(files))).toEqual([]);
});

test("다중 상속은 파이썬의 탐색 순서를 따른다", async () => {
  expect(edges(await run({ "a.py": "class Base:\n    def run(self): pass\nclass B(Base): pass\nclass C(Base):\n    def run(self): pass\nclass A(B, C):\n    def go(self): self.run()\n    def up(self): super().run()\n" })))
    .toEqual(["a.py::A.go -> a.py::C.run", "a.py::A.up -> a.py::C.run"]);
});

test("중첩 함수가 다시 받은 self와 cls는 바깥 클래스가 아니다", async () => {
  expect(edges(await run({ "a.py": "class Registry:\n    def setup(self): pass\n    def setup2(self): pass\n    def register(self):\n        def deco(cls): cls.setup()\n        def inner(): self.setup2()\n        return deco\nclass Other:\n    def setup(self): pass\n" })))
    .toEqual(["a.py::Registry.register -> a.py::Registry.setup2"]);
});

test("너무 깊은 파일은 알리고 나머지를 계속 분석한다", async () => {
  const result = await run({
    "deep.py": `x = 1\nif x == 0: pass\n${Array.from({ length: 1500 }, (_, i) => `elif x == ${i}: pass\n`).join("")}`,
    "ok.py": "def f(): pass\ndef g(): f()\n",
  });
  expect(edges(result)).toEqual(["ok.py::g -> ok.py::f"]);
  expect(result.skipped.map((s) => s.path)).toEqual(["deep.py"]);
});

test("함수 안의 클래스에 같은 이름의 메서드가 있어도 바깥 함수로 연결한다", async () => {
  expect(edges(await run({ "a.py": "def load(): pass\ndef run():\n    class Local:\n        def load(self): pass\n    load()\n" }))).toEqual(["a.py::run -> a.py::load"]);
});
