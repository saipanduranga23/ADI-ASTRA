import ast
import operator
import re
from datetime import datetime


_BINARY_OPERATORS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UNARY_OPERATORS = {ast.UAdd: operator.pos, ast.USub: operator.neg}


def _evaluate(node: ast.AST) -> float:
    if isinstance(node, ast.Constant) and type(node.value) in (int, float):
        return node.value
    if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPERATORS:
        return _UNARY_OPERATORS[type(node.op)](_evaluate(node.operand))
    if isinstance(node, ast.BinOp) and type(node.op) in _BINARY_OPERATORS:
        left, right = _evaluate(node.left), _evaluate(node.right)
        if isinstance(node.op, ast.Pow) and abs(right) > 100:
            raise ValueError("Exponent is too large.")
        result = _BINARY_OPERATORS[type(node.op)](left, right)
        if abs(result) > 1e100:
            raise ValueError("Result is too large.")
        return result
    raise ValueError("Only basic arithmetic is supported.")


def calculate(expression: str) -> int | float:
    if not expression.strip() or len(expression) > 100:
        raise ValueError("Enter an arithmetic expression of at most 100 characters.")
    try:
        result = _evaluate(ast.parse(expression, mode="eval").body)
    except (SyntaxError, ZeroDivisionError, OverflowError) as exc:
        raise ValueError("That arithmetic expression is not valid.") from exc
    if not isinstance(result, (int, float)) or not float("-inf") < result < float("inf"):
        raise ValueError("The expression did not produce a finite number.")
    return int(result) if isinstance(result, float) and result.is_integer() else result


def answer_builtin_tool(prompt: str) -> str | None:
    normalized = prompt.strip()
    if re.search(r"\b(what(?:'s| is) the time|what time is it|current time|tell me the time)\b", normalized, re.I):
        return datetime.now().astimezone().strftime("The current local time is %I:%M:%S %p (%Z).")
    if re.search(r"\b(what(?:'s| is) the date|what date is it|today(?:'s)? date|current date|what day is it)\b", normalized, re.I):
        return datetime.now().astimezone().strftime("Today is %A, %B %d, %Y.")
    match = re.fullmatch(
        r"\s*(?:calculate|compute|what is|what's)\s+([-+*/().\d\s%]+)\??\s*",
        normalized,
        re.I,
    )
    if not match:
        return None
    expression = match.group(1).strip()
    try:
        return f"{expression} = {calculate(expression)}"
    except ValueError as exc:
        return str(exc)
