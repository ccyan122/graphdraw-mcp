# ================================
# packages/mcp-server/src/analyze.py
#
# 파이썬 폴더의 함수, 클래스, 호출 관계를 JSON으로 출력합니다. 대상 코드는 실행하지 않습니다.
#
# Classes
#   - Definition : 그래프에 그릴 정의 (id, kind, path, line, parent, module, node)
#   - Module     : 파일 하나 (path, name, is_package, tree, names, imports, stars)
#   - Scope      : 호출이 일어난 위치 (source, owner, shadowed)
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


@dataclass
class Module:
    path: str
    name: str
    is_package: bool
    tree: ast.Module
    names: dict[str, Definition] = field(default_factory=dict)
    # 이름마다 (상대 import인지, 점으로 이은 경로). try/except로 여러 곳에서 가져올 수 있어 목록이다
    imports: dict[str, list[tuple[bool, str]]] = field(default_factory=lambda: defaultdict(list))
    stars: list[tuple[bool, str]] = field(default_factory=list)

    @property
    def package(self) -> str:
        """상대 import의 기준이 되는 패키지 이름을 반환합니다."""
        return self.name if self.is_package else self.name.rpartition(".")[0]


@dataclass(frozen=True)
class Scope:
    source: str
    owner: Definition | None
    shadowed: frozenset[str]


class Project:
    def __init__(self, root: str) -> None:
        """폴더의 모든 파일을 읽고 정의와 import를 모읍니다."""
        self.root = os.path.abspath(root)
        self.modules: dict[str, Module] = {}
        self.files: list[Module] = []
        self.skipped: list[dict[str, str]] = []
        self.defs: dict[str, Definition] = {}
        self.methods: dict[str, list[Definition]] = defaultdict(list)
        self.calls: dict[tuple[str, str], bool] = {}
        self.ambiguous: dict[str, int] = defaultdict(int)

        for path in python_files(self.root):
            self._read(path)
        self.packages = {m.name for m in self.files if m.is_package}
        self.suffixes: dict[str, list[Module]] = defaultdict(list)
        for module in self.files:
            self._collect(module, module.tree, None)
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
                if isinstance(child, ast.ClassDef) and known.kind == "class":
                    self._collect(module, child, known)
            elif not isinstance(child, ast.expr):
                self._collect(module, child, parent)

    def _collect_imports(self, module: Module) -> None:
        """파일 안의 모든 import가 어떤 이름을 가리키는지 기록합니다."""
        for node in ast.walk(module.tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    path = alias.name if alias.asname else alias.name.partition(".")[0]
                    module.imports[alias.asname or path].append((False, path))
            elif isinstance(node, ast.ImportFrom):
                base = node.module or ""
                if node.level:
                    parts = module.package.split(".") if module.package else []
                    if node.level - 1 > len(parts):
                        continue
                    base = ".".join(filter(None, [*parts[: len(parts) - node.level + 1], base]))
                for alias in node.names:
                    if alias.name == "*":
                        module.stars.append((node.level > 0, base))
                    else:
                        module.imports[alias.asname or alias.name].append((node.level > 0, f"{base}.{alias.name}".strip(".")))

    def _find_module(self, name: str, relative: bool, importer: Module) -> Module | None:
        """import 경로가 가리키는 저장소 안의 파일을 찾습니다."""
        if relative:
            return self.modules.get(name)
        root_name = os.path.basename(self.root)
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

    def _is_local_import(self, name: str, module: Module) -> bool:
        """import한 이름이 저장소 안의 파일이나 그 안의 값인지 확인합니다."""
        return any(
            self._find_module(path, relative, module) or self._find_module(path.rpartition(".")[0], relative, module)
            for relative, path in module.imports[name]
        )

    def _import(self, path: str, relative: bool, importer: Module, seen: frozenset) -> Definition | None:
        """점으로 이은 import 경로가 가리키는 정의를 찾습니다."""
        parts = path.split(".")
        for i in range(len(parts) - 1, -1, -1):
            module = self._find_module(".".join(parts[:i]), relative, importer)
            if module:
                found = self._member(module, parts[i:], seen)
                if found:
                    return found
        return None

    def _member(self, module: Module, parts: list[str], seen: frozenset = frozenset()) -> Definition | None:
        """파일에서 보이는 이름을 정의, import, 별표 import 순서로 찾습니다."""
        key = (module.path, *parts)
        if key in seen:
            return None
        seen = seen | {key}
        found = module.names.get(".".join(parts))
        if found:
            return found
        head, rest = parts[0], parts[1:]
        owner = module.names.get(".".join(parts[:-1]))
        if owner and owner.kind == "class":
            return self._method(owner, parts[-1])
        if head in module.names:
            return None
        for relative, path in module.imports.get(head, []):
            found = self._import(".".join([path, *rest]), relative, module, seen)
            if found:
                return found
        for relative, path in module.stars:
            target = self._find_module(path, relative, module)
            found = target and self._member(target, parts, seen)
            if found:
                return found
        return None

    def _method(self, owner: Definition, name: str, skip_self: bool = False, seen: frozenset = frozenset()) -> Definition | None:
        """클래스와 저장소 안의 부모 클래스에서 메서드를 찾습니다."""
        if owner.id in seen:
            return None
        if not skip_self:
            found = owner.module.names.get(f"{module_name(owner)}{name}")
            if found:
                return found
        for base in owner.node.bases:
            path = dotted(base)
            parent = path and self._member(owner.module, path)
            if parent and parent.kind == "class":
                found = self._method(parent, name, seen=seen | {owner.id})
                if found:
                    return found
        return None

    def analyze(self) -> dict:
        """모든 호출을 해석하고 출력할 결과를 만듭니다."""
        for module in self.files:
            source = f"{module.path}::<module>"
            try:
                self._visit_children(module.tree, module, Scope(source, None, frozenset()))
            except RecursionError:
                self.skipped.append({"path": module.path, "reason": "식이 너무 깊어 일부 호출을 읽지 못했습니다"})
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
            self._visit(node.body, module, Scope(scope.source, scope.owner, scope.shadowed | argument_names(node.args)))
            return
        if isinstance(node, ast.Call):
            self._record(node.func, module, scope)
        self._visit_children(node, module, scope)

    def _enter(self, node: ast.AST, module: Module, scope: Scope) -> Scope:
        """정의 안쪽의 위치를 만듭니다. 함수 안에 중첩된 정의는 바깥 함수에 합칩니다."""
        in_function = not scope.source.endswith("::<module>")
        known = None if in_function else module.names.get(f"{module_name(scope.owner)}{node.name}")
        if isinstance(node, ast.ClassDef):
            return Scope(scope.source, known, scope.shadowed)
        return Scope(known.id if known else scope.source, scope.owner, scope.shadowed | local_names(node))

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
            return self._method(scope.owner, func.attr, skip_self=True) if scope.owner else None
        path = dotted(func)
        if path is None:
            return None
        if path[0] in ("self", "cls") and scope.owner:
            return self._method(scope.owner, path[1]) if len(path) == 2 else None
        return None if path[0] in scope.shadowed else self._member(module, path)

    def _is_external(self, func: ast.expr, module: Module, scope: Scope) -> bool:
        """저장소 밖의 대상을 부르는 것이 분명한지 확인합니다."""
        if is_super(func):
            return True
        node = func
        while isinstance(node, (ast.Attribute, ast.Subscript, ast.Call)):
            node = node.func if isinstance(node, ast.Call) else node.value
        if isinstance(node, ast.Name):
            return node.id in module.imports and node.id not in scope.shadowed and not self._is_local_import(node.id, module)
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


def local_names(function: ast.AST) -> set[str]:
    """함수 안에서 새로 정해져 바깥의 같은 이름을 가리는 이름을 모읍니다."""
    names = argument_names(function.args)
    shared: set[str] = set()
    stack: list[ast.AST] = list(function.body)
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Global):
            shared.update(node.names)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        elif isinstance(node, (*Function, ast.ClassDef)):
            names.add(node.name)
            continue
        elif isinstance(node, ast.ExceptHandler) and node.name:
            names.add(node.name)
        stack.extend(ast.iter_child_nodes(node))
    return names - shared


def main(root: str) -> None:
    """폴더를 분석해 표준 출력에 씁니다."""
    warnings.simplefilter("ignore")
    json.dump(Project(root).analyze(), sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1])
