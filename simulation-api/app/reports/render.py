"""Render del informe: plantilla Jinja + CSS inline -> HTML autocontenido -> PDF (WeasyPrint)."""

from pathlib import Path

from jinja2 import Environment, FileSystemLoader
from markupsafe import Markup

from app.errors import ApiError
from app.reports.data import ReportData
from app.reports.map_svg import COLORS

REPORTS_DIR = Path(__file__).parent
TEMPLATES = REPORTS_DIR / "templates"
_env = Environment(loader=FileSystemLoader(TEMPLATES), autoescape=True)


def _num(value, decimals: int = 0) -> str:
    """1234.5 -> '1.234,5' (miles con punto, decimales con coma)."""
    if value is None:
        return "—"
    s = f"{value:,.{decimals}f}"
    return s.replace(",", "§").replace(".", ",").replace("§", ".")


def _signed(value, decimals: int = 0) -> str:
    """Con signo explícito (+/−) para no depender solo del color."""
    if value is None:
        return "—"
    n = _num(abs(value), decimals)
    if round(abs(value), decimals) == 0:
        return n
    return ("+" if value > 0 else "−") + n


def _arrow(value) -> str:
    if value is None or value == 0:
        return "■"
    return "▲" if value > 0 else "▼"


def _pct(fraction, decimals: int = 0) -> str:
    return _num(fraction * 100, decimals) + "%"


def _css_string(value: str) -> Markup:
    """Literal de cadena CSS (para `content:` en los márgenes de página)."""
    s = str(value).replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\A ")
    return Markup('"' + s.replace("<", "\\3C ") + '"')


def _tone(value, better: str = "lower") -> str:
    """Clase de color de un cambio: 'good' | 'bad' | 'neutral' (0 = neutral)."""
    if not value:
        return "neutral"
    return "good" if (value < 0) == (better == "lower") else "bad"


_env.filters.update(num=_num, signed=_signed, arrow=_arrow, pct=_pct, css_string=_css_string, tone=_tone)


def render_html(data: ReportData) -> str:
    css = (TEMPLATES / "report.css").read_text()
    return _env.get_template("report.html.j2").render(d=data, css=css, colors=COLORS)



def render_pdf(html: str) -> bytes:
    try:
        from weasyprint import HTML  # import perezoso: necesita pango del sistema

        return HTML(string=html, base_url=str(REPORTS_DIR) + "/").write_pdf()
    except (ImportError, OSError) as exc:  # OSError: libs nativas (pango/gobject) no encontradas
        raise ApiError(
            501,
            "PDF_UNAVAILABLE",
            "El PDF no está disponible en este servidor (faltan librerías de WeasyPrint). "
            "Usa format=html o corre la API en Docker.",
        ) from exc
