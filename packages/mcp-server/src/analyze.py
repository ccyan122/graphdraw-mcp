# ================================
# packages/mcp-server/src/analyze.py
#
# 파이썬 폴더의 함수, 클래스, 호출 관계를 JSON으로 출력합니다. 대상 코드는 실행하지 않습니다.
#
# Classes
#   - Definition : 그래프에 그릴 정의 (id, kind, path, line, parent, module, node)
#   - Module     : 파일 하나 (path, name, is_package, tree, names, imports, stars)
#   - Scope      : 호출이 일어난 위치 (source, owner, bindings)
#   - Project    : 정의를 모으고 호출을 해석하는 분석기
#
# Functions
#   - main(root: str) -> None : 폴더를 분석해 표준 출력에 씁니다.
# ================================
from __future__ import annotations

import ast
import json
import os
import sys
import warnings
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field

SKIPPED_DIRS = {"venv", "env", "node_modules", "__pycache__", "site-packages", "build", "dist"}
STDLIB = getattr(sys, "stdlib_module_names", frozenset())
# 대상이 list나 str일 때가 많아 이름만으로는 추정하지 않는다
BUILTIN_METHODS = {name for kind in (str, bytes, bytearray, list, dict, set, tuple) for name in dir(kind) if not name.startswith("__")}
Function = (ast.FunctionDef, ast.AsyncFunctionDef)
Comprehension = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)
Literal = (ast.Constant, ast.JoinedStr, ast.List, ast.Tuple, ast.Dict, ast.Set, ast.ListComp, ast.SetComp, ast.DictComp)


@dataclass
class Definition:
    id: str
    kind: str
    path: str
    line: int
    parent: str | None
    module: Module
    node: ast.AST


# (상대 import인지, 점으로 이은 경로)
Import = tuple[bool, str]


@dataclass
class Module:
    path: str
    name: str
    is_package: bool
    tree: ast.Module
    names: dict[str, Definition] = field(default_factory=dict)
    # try/except로 같은 이름을 여러 곳에서 가져올 수 있어 목록이다
    imports: dict[str, list[Import]] = field(default_factory=lambda: defaultdict(list))
    stars: list[Import] = field(default_factory=list)

    @property
    def package(self) -> str:
        """상대 import의 기준이 되는 패키지 이름을 반환합니다."""
        return self.name if self.is_package else self.name.rpartition(".")[0]


@dataclass(frozen=True)
class Scope:
    source: str
    owner: Definition | None
    # 함수 안에서 정해진 이름과 그 import. import가 아니면 빈 목록이다
    bindings: dict[str, list[Import]]


class Project:
    def __init__(self, root: str) -> None:
        """폴더의 모든 파일을 읽고 정의와 import를 모읍니다."""
        self.root = os.path.abspath(root)
        # 큰 저장소의 하위 폴더일 수 있어 "sub", "pkg.sub"처럼 상위 폴더를 붙인 이름도 이 폴더로 본다
        parts = self.root.split(os.sep)
        self.root_names = [".".join(parts[i:]) for i in range(len(parts) - 1, -1, -1)]
        self.modules: dict[str, Module] = {}
        self.files: list[Module] = []
        self.skipped: list[dict[str, str]] = []
        self.defs: dict[str, Definition] = {}
        self.methods: dict[str, list[Definition]] = defaultdict(list)
        self.calls: dict[tuple[str, str], bool] = {}
        self.ambiguous: dict[str, int] = defaultdict(int)
        self.orders: dict[str, list[Definition]] = {}

        for path in python_files(self.root):
            self._read(path)
        self.packages = {m.name for m in self.files if m.is_package}
        self.suffixes: dict[str, list[Module]] = defaultdict(list)
        for module in self.files:
            try:
                self._collect(module, module.tree, None)
            except RecursionError:
                self._skip_deep(module)
            self._collect_imports(module)
            parts = module.name.split(".")
            for i in range(1, len(parts)):
                # 패키지 안쪽부터 시작하는 경로로는 import할 수 없다
                if ".".join(parts[:i]) not in self.packages:
                    self.suffixes[".".join(parts[i:])].append(module)

    def _read(self, path: str) -> None:
        """파일 하나를 구문 분석합니다. 읽지 못하면 skipped에 남깁니다."""
        relative = os.path.relpath(path, self.root).replace(os.sep, "/")
        try:
            with open(path, "rb") as file:
                tree = ast.parse(file.read())
        except (SyntaxError, ValueError, RecursionError, MemoryError, OSError) as error:
            self.skipped.append({"path": relative, "reason": f"{type(error).__name__}: {error}"})
            return
        parts = relative[: -len(".py")].split("/")
        is_package = parts[-1] == "__init__"
        module = Module(relative, ".".join(parts[:-1] if is_package else parts), is_package, tree)
        self.files.append(module)
        if is_package or module.name not in self.modules:
            self.modules[module.name] = module

    def _skip_deep(self, module: Module) -> None:
        """중첩이 너무 깊어 일부만 읽은 파일을 한 번만 알립니다."""
        if all(item["path"] != module.path for item in self.skipped):
            self.skipped.append({"path": module.path, "reason": "중첩이 너무 깊어 일부 호출을 읽지 못했습니다"})

    def _collect(self, module: Module, node: ast.AST, parent: Definition | None) -> None:
        """함수 안쪽을 뺀 모든 정의를 등록합니다."""
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (*Function, ast.ClassDef)):
                name = f"{module_name(parent)}{child.name}"
                known = module.names.get(name)
                if known is None:
                    kind = "class" if isinstance(child, ast.ClassDef) else "function"
                    parent_id = parent.id if parent else None
                    known = Definition(f"{module.path}::{name}", kind, module.path, child.lineno, parent_id, module, child)
                    module.names[name] = self.defs[known.id] = known
                    if parent and kind == "function":
                        self.methods[child.name].append(known)
                if isinstance(child, ast.ClassDef):
                    if known.kind == "function":
                        # 조건에 따라 함수나 클래스로 정의한 이름은 메서드까지 담을 수 있는 클래스로 본다
                        known.kind, known.line, known.node = "class", child.lineno, child
                        if parent:
                            self.methods[child.name].remove(known)
                    self._collect(module, child, known)
            elif not isinstance(child, ast.expr):
                self._collect(module, child, parent)

    def _collect_imports(self, module: Module) -> None:
        """함수 밖의 import가 어떤 이름을 가리키는지 기록합니다."""
        for node in own_nodes(module.tree.body):
            for name, target in imported_names(node, module):
                if name == "*":
                    module.stars.append(target)
                else:
                    module.imports[name].append(target)

    def _find_module(self, name: str, relative: bool, importer: Module) -> Module | None:
        """import 경로가 가리키는 저장소 안의 파일을 찾습니다."""
        if relative:
            return self.modules.get(name)
        for root_name in self.root_names:
            if name == root_name and "" in self.packages:
                return self.modules[""]
            if name.startswith(f"{root_name}.") and name[len(root_name) + 1 :] in self.modules:
                return self.modules[name[len(root_name) + 1 :]]
        # 폴더 자체가 패키지면 안의 파일은 앞에 패키지 이름을 붙여야만 가져올 수 있다
        if "" in self.packages:
            return None
        if name and name in self.modules:
            return self.modules[name]
        if name.partition(".")[0] in STDLIB:
            return None
        if importer.package not in self.packages:
            sibling = self.modules.get(f"{importer.package}.{name}")
            if sibling:
                return sibling
        found = self.suffixes.get(name, [])
        return found[0] if len(found) == 1 else None

    def _is_local_import(self, targets: list[Import], module: Module) -> bool:
        """import한 이름이 저장소 안의 파일이나 그 안의 값인지 확인합니다."""
        return any(
            self._find_module(path, relative, module) or self._find_module(path.rpartition(".")[0], relative, module)
            for relative, path in targets
        )

    def _import(self, targets: list[Import], rest: list[str], importer: Module, seen: set[tuple[str, str]]) -> Definition | None:
        """import한 이름과 그 뒤에 이어지는 이름이 가리키는 정의를 찾습니다."""
        for relative, path in targets:
            parts = [*path.split("."), *rest]
            for i in range(len(parts) - 1, -1, -1):
                module = self._find_module(".".join(parts[:i]), relative, importer)
                found = module and self._member(module, parts[i:], seen)
                if found:
                    return found
        return None

    def _member(self, module: Module, parts: list[str], seen: set[tuple[str, str]]) -> Definition | None:
        """파일에서 보이는 이름을 정의, import, 별표 import 순서로 찾습니다."""
        # 순환 import에서는 뒤의 경로가 계속 길어질 수 있어 첫 이름만으로 방문 여부를 판단한다
        key = (module.path, parts[0])
        if key in seen:
            return None
        seen.add(key)
        found = module.names.get(".".join(parts))
        if found:
            return found
        owner = module.names.get(".".join(parts[:-1]))
        if owner and owner.kind == "class":
            return self._method(owner, parts[-1])
        if parts[0] in module.names:
            return None
        found = self._import(module.imports.get(parts[0], []), parts[1:], module, seen)
        if found:
            return found
        for relative, path in module.stars:
            target = self._find_module(path, relative, module)
            found = target and self._member(target, parts, seen)
            if found:
                return found
        return None

    def _method(self, owner: Definition, name: str, after_self: bool = False) -> Definition | None:
        """클래스와 저장소 안의 부모 클래스에서 메서드를 찾습니다."""
        for cls in self._order(owner)[after_self:]:
            found = cls.module.names.get(f"{module_name(cls)}{name}")
            if found:
                return found
        return None

    def _order(self, owner: Definition) -> list[Definition]:
        """파이썬이 메서드를 찾는 순서(C3)로 자신과 부모 클래스를 나열합니다."""
        if owner.id in self.orders:
            return self.orders[owner.id]
        # 잘못된 순환 상속에서도 끝나도록 계산하는 동안에는 자신만 있는 것으로 둔다
        self.orders[owner.id] = [owner]
        paths = [path for path in map(dotted, owner.node.bases) if path]
        bases = [base for path in paths if (base := self._member(owner.module, path, set())) and base.kind == "class"]
        waiting = [list(self._order(base)) for base in bases] + [bases]
        order = [owner]
        while waiting := [classes for classes in waiting if classes]:
            heads = [classes[0] for classes in waiting]
            following = {cls.id for classes in waiting for cls in classes[1:]}
            chosen = next((cls for cls in heads if cls.id not in following), heads[0])
            if all(cls.id != chosen.id for cls in order):
                order.append(chosen)
            waiting = [[cls for cls in classes if cls.id != chosen.id] for classes in waiting]
        self.orders[owner.id] = order
        return order

    def analyze(self) -> dict:
        """모든 호출을 해석하고 출력할 결과를 만듭니다."""
        for module in self.files:
            source = f"{module.path}::<module>"
            try:
                self._visit_children(module.tree, module, Scope(source, None, {}))
            except RecursionError:
                self._skip_deep(module)
            if any(caller == source for caller, _ in self.calls):
                self.defs[source] = Definition(source, "module", module.path, 1, None, module, module.tree)
        return {
            "files": len(self.files),
            "skipped": self.skipped,
            "defs": [{key: getattr(d, key) for key in ("id", "kind", "path", "line", "parent")} for d in self.defs.values()],
            "calls": [{"source": s, "target": t, "guessed": guessed} for (s, t), guessed in self.calls.items()],
            "ambiguous": self.ambiguous,
        }

    def _visit_children(self, node: ast.AST, module: Module, scope: Scope) -> None:
        """하위 노드를 차례로 방문합니다."""
        for child in ast.iter_child_nodes(node):
            self._visit(child, module, scope)

    def _visit(self, node: ast.AST, module: Module, scope: Scope) -> None:
        """호출을 기록하며, 정의를 만나면 호출이 속하는 위치를 바꿉니다."""
        if isinstance(node, (*Function, ast.ClassDef)):
            for decorator in node.decorator_list:
                if not isinstance(decorator, ast.Call):
                    self._record(decorator, module, scope)
                self._visit(decorator, module, scope)
            inside = self._enter(node, module, scope)
            if isinstance(node, ast.ClassDef):
                for value in [*node.bases, *node.keywords]:
                    self._visit(value, module, scope)
            else:
                self._visit(node.args, module, scope)
            for statement in node.body:
                self._visit(statement, module, inside)
            return
        if isinstance(node, ast.Lambda):
            self._visit(node.args, module, scope)
            self._visit(node.body, module, Scope(scope.source, scope.owner, {**scope.bindings, **{name: [] for name in argument_names(node.args)}}))
            return
        if isinstance(node, Comprehension):
            self._visit_comprehension(node, module, scope)
            return
        if isinstance(node, ast.Call):
            self._record(node.func, module, scope)
        self._visit_children(node, module, scope)

    def _visit_comprehension(self, node: ast.AST, module: Module, scope: Scope) -> None:
        """반복 변수가 컴프리헨션 안에서만 바깥의 같은 이름을 가리게 합니다."""
        # 첫 반복 대상만 바깥 범위에서 계산된다
        first = node.generators[0].iter
        self._visit(first, module, scope)
        names = {name.id for generator in node.generators for name in target_names(generator)}
        inside = Scope(scope.source, scope.owner, {**scope.bindings, **{name: [] for name in names}})
        for child in ast.iter_child_nodes(node):
            for part in ast.iter_child_nodes(child) if isinstance(child, ast.comprehension) else [child]:
                if part is not first:
                    self._visit(part, module, inside)

    def _enter(self, node: ast.AST, module: Module, scope: Scope) -> Scope:
        """정의 안쪽의 위치를 만듭니다. 함수 안에 중첩된 정의는 바깥 함수에 합칩니다."""
        in_function = not scope.source.endswith("::<module>")
        known = None if in_function else module.names.get(f"{module_name(scope.owner)}{node.name}")
        if isinstance(node, ast.ClassDef):
            return Scope(scope.source, known, scope.bindings)
        # 중첩 함수가 self나 cls를 다시 받으면 바깥 클래스의 것이 아니다
        rebound = known is None and argument_names(node.args) & {"self", "cls"}
        owner = None if rebound else scope.owner
        return Scope(known.id if known else scope.source, owner, {**scope.bindings, **local_names(node, module)})

    def _record(self, func: ast.expr, module: Module, scope: Scope) -> None:
        """호출 대상을 해석해 확정, 추정, 모호 중 하나로 기록합니다."""
        target = self._resolve(func, module, scope)
        if target:
            if target.kind == "class":
                target = target.module.names.get(f"{module_name(target)}__init__", target)
            self._add_call(scope.source, target.id, False)
        elif isinstance(func, ast.Attribute) and not self._is_external(func, module, scope):
            candidates = self.methods.get(func.attr, [])
            if len(candidates) == 1 and func.attr not in BUILTIN_METHODS:
                self._add_call(scope.source, candidates[0].id, True)
            else:
                for candidate in candidates:
                    self.ambiguous[candidate.id] += 1

    def _add_call(self, source: str, target: str, guessed: bool) -> None:
        """같은 호출을 하나로 합칩니다. 확정이 추정보다 앞섭니다."""
        if source != target:
            self.calls[source, target] = guessed and self.calls.get((source, target), True)

    def _resolve(self, func: ast.expr, module: Module, scope: Scope) -> Definition | None:
        """이름만으로 확실히 알 수 있는 호출 대상을 찾습니다."""
        if is_super(func):
            return self._method(scope.owner, func.attr, after_self=True) if scope.owner else None
        path = dotted(func)
        if path is None:
            return None
        if path[0] in ("self", "cls") and scope.owner:
            return self._method(scope.owner, path[1]) if len(path) == 2 else None
        if path[0] in scope.bindings:
            return self._import(scope.bindings[path[0]], path[1:], module, set())
        return self._member(module, path, set())

    def _is_external(self, func: ast.expr, module: Module, scope: Scope) -> bool:
        """저장소 밖의 대상을 부르는 것이 분명한지 확인합니다."""
        if is_super(func):
            return True
        node = func
        while isinstance(node, (ast.Attribute, ast.Subscript, ast.Call)):
            node = node.func if isinstance(node, ast.Call) else node.value
        if isinstance(node, ast.Name):
            targets = scope.bindings.get(node.id, module.imports.get(node.id, []))
            return bool(targets) and not self._is_local_import(targets, module)
        return isinstance(node, Literal)


def python_files(root: str) -> Iterator[str]:
    """가상 환경과 숨은 폴더를 뺀 모든 파이썬 파일을 이름순으로 찾습니다."""
    for folder, folders, files in os.walk(root):
        folders[:] = sorted(
            name for name in folders
            if name not in SKIPPED_DIRS and not name.startswith(".") and not os.path.exists(os.path.join(folder, name, "pyvenv.cfg"))
        )
        yield from (os.path.join(folder, name) for name in sorted(files) if name.endswith(".py"))


def module_name(owner: Definition | None) -> str:
    """클래스 안의 이름 앞에 붙일 'Outer.Inner.' 형태의 접두사를 반환합니다."""
    return f"{owner.id.partition('::')[2]}." if owner else ""


def dotted(node: ast.AST) -> list[str] | None:
    """a.b.c 형태의 식을 이름 목록으로 바꿉니다."""
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    return [node.id, *reversed(parts)] if isinstance(node, ast.Name) else None


def is_super(func: ast.expr) -> bool:
    """super().method 형태인지 확인합니다."""
    return (
        isinstance(func, ast.Attribute) and isinstance(func.value, ast.Call)
        and isinstance(func.value.func, ast.Name) and func.value.func.id == "super"
    )


def argument_names(args: ast.arguments) -> set[str]:
    """매개변수 이름을 모읍니다."""
    every = [*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg]
    return {arg.arg for arg in every if arg}


def target_names(generator: ast.comprehension) -> list[ast.Name]:
    """컴프리헨션의 for가 값을 넣는 이름을 모읍니다."""
    return [node for node in ast.walk(generator.target) if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store)]


def own_nodes(body: list[ast.stmt]) -> Iterator[ast.AST]:
    """안쪽 함수와 클래스의 내용을 뺀 모든 노드를 찾습니다."""
    stack: list[ast.AST] = list(reversed(body))
    while stack:
        node = stack.pop()
        yield node
        if not isinstance(node, (*Function, ast.ClassDef)):
            stack.extend(reversed(list(ast.iter_child_nodes(node))))


def imported_names(node: ast.AST, module: Module) -> Iterator[tuple[str, Import]]:
    """import 문이 만드는 이름과 그 이름이 가리키는 경로를 찾습니다."""
    if isinstance(node, ast.Import):
        for alias in node.names:
            path = alias.name if alias.asname else alias.name.partition(".")[0]
            yield alias.asname or path, (False, path)
    elif isinstance(node, ast.ImportFrom):
        base = node.module or ""
        if node.level:
            parts = module.package.split(".") if module.package else []
            if node.level - 1 > len(parts):
                return
            base = ".".join(filter(None, [*parts[: len(parts) - node.level + 1], base]))
        for alias in node.names:
            path = base if alias.name == "*" else f"{base}.{alias.name}".strip(".")
            yield alias.asname or alias.name, (node.level > 0, path)


def local_names(function: ast.AST, module: Module) -> dict[str, list[Import]]:
    """함수 안에서 새로 정해져 바깥의 같은 이름을 가리는 이름을 모읍니다."""
    names: dict[str, list[Import]] = {name: [] for name in argument_names(function.args)}
    shared: set[str] = set()
    # 컴프리헨션의 반복 변수는 함수의 지역 변수가 아니다
    loops: set[ast.Name] = set()
    for node in own_nodes(function.body):
        if isinstance(node, ast.Global):
            shared.update(node.names)
        elif isinstance(node, ast.comprehension):
            loops.update(target_names(node))
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store) and node not in loops:
            names.setdefault(node.id, [])
        elif isinstance(node, (*Function, ast.ClassDef, ast.ExceptHandler)) and node.name:
            names.setdefault(node.name, [])
        elif type(node).__name__ in ("MatchAs", "MatchStar", "MatchMapping"):
            captured = node.rest if type(node).__name__ == "MatchMapping" else node.name
            if captured:
                names.setdefault(captured, [])
        for name, target in imported_names(node, module):
            names.setdefault(name, []).append(target)
    return {name: targets for name, targets in names.items() if name not in shared}


def main(root: str) -> None:
    """폴더를 분석해 표준 출력에 씁니다."""
    warnings.simplefilter("ignore")
    json.dump(Project(root).analyze(), sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1])
