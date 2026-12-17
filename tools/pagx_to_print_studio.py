#!/usr/bin/env python3
"""
pagx_to_print_studio.py

Convert ArcGIS Pro layouts into Print Studio templates (.json) that can be
loaded with the widget's "Import template..." button.

Input can be:
  * a layout file (.pagx)      - standard library only, any Python 3.8+
  * a project (.aprx)          - needs arcpy (ArcGIS Pro's Python)
  * CURRENT                    - the project open in ArcGIS Pro (Python window
                                 or the PrintStudio.pyt toolbox)

For an .aprx, each layout is exported with arcpy's Layout.exportToPAGX() to a
temporary .pagx, which is then converted.

Usage (command line):
    python pagx_to_print_studio.py MyLayout.pagx
    python pagx_to_print_studio.py MyLayout.pagx -o out.json --name "A3 Site Plan"
    python pagx_to_print_studio.py MyLayout.pagx --page-size a3 --orientation landscape
    propy pagx_to_print_studio.py Project.aprx                      (every layout)
    propy pagx_to_print_studio.py Project.aprx --layout "Site Plan" --out-dir C:/temp

Usage (ArcGIS Pro Python window):
    import sys; sys.path.append(r"N:/path/to/tools")
    import pagx_to_print_studio as ps
    ps.convert_project("CURRENT", out_dir=r"C:/temp")              (every layout)
    ps.convert_project("CURRENT", ["Site Plan"], out_dir=r"C:/temp")

What converts:
    Map frame          -> mapFrame
    Text / paragraph   -> text  (dynamic text tags become placeholders; see warnings)
    Rectangle/polygon  -> rect  (bounding box, fill and outline)
    Straight line      -> rect  (thin filled bar, horizontal or vertical lines only)
    North arrow        -> northArrow
    Scale bar / line   -> scaleBar
    Legend             -> legend
    Table frame        -> attributeTable (pick the layer and fields in the widget)
    Picture            -> image (embedded as a data URL, PNG/SVG under 1 MB)
    Group              -> its children, flattened

Anything else is skipped and reported. Check the result in the widget's
layout editor: fonts, dynamic text and complex symbols will need a touch-up.
"""

import argparse
import base64
import json
import math
import os
import re
import sys
import uuid

# --- Print Studio page model -------------------------------------------------
# Print Studio lays a page out in pixels at 150 dpi, origin top-left
# (see src/runtime/pageSize.ts). Sizes below are portrait, in inches.
DPI = 150
PAGE_SIZES_IN = {
    'letter': (8.5, 11.0),
    'tabloid': (11.0, 17.0),
    'a4': (8.27, 11.69),
    'a3': (11.69, 16.54),
}
# Exact pixel sizes the widget uses, so elements fit its page precisely.
PAGE_SIZES_PX = {
    'letter': (1275, 1650),
    'tabloid': (1650, 2550),
    'a4': (1240, 1754),
    'a3': (1754, 2481),
}
MAX_IMAGE_BYTES = 1024 * 1024  # the widget's own upload limit

# --- CIM units -----------------------------------------------------------------
# Linear-unit WKIDs ArcGIS Pro uses for layout pages -> inches per unit.
PAGE_UNIT_TO_INCH = {
    109008: 1.0,           # inch
    1033: 1 / 2.54,        # centimetre
    1025: 1 / 25.4,        # millimetre
    9001: 1 / 0.0254,      # metre
    9002: 12.0,            # foot
    109013: 1 / 72.0,      # point
}
# Scale bar unit WKIDs -> Print Studio unit.
SCALEBAR_UNITS = {
    9036: 'km', 9001: 'm', 9002: 'ft', 9003: 'ft',
    9093: 'mi', 9035: 'mi', 9030: 'mi',  # statute / international / nautical -> mi
}

PT_TO_IN = 1 / 72.0


class Converter:
    def __init__(self, cim, page_size=None, orientation=None, name=None, base_dir='.'):
        self.cim = cim
        self.base_dir = base_dir
        self.warnings = []
        self.elements = []

        layout = cim.get('layoutDefinition') or cim
        if layout.get('type') != 'CIMLayout':
            raise ValueError('This file does not contain an ArcGIS Pro layout (no CIMLayout found).')
        self.layout = layout

        page = layout.get('page') or {}
        uwkid = (page.get('units') or {}).get('uwkid', 109008)
        if uwkid not in PAGE_UNIT_TO_INCH:
            self.warn('Unknown page unit WKID %s; assuming inches.' % uwkid)
        self.unit_in = PAGE_UNIT_TO_INCH.get(uwkid, 1.0)
        self.src_w_in = float(page.get('width', 8.5)) * self.unit_in
        self.src_h_in = float(page.get('height', 11)) * self.unit_in

        self.orientation = orientation or ('landscape' if self.src_w_in > self.src_h_in else 'portrait')
        self.page_size = page_size or self.closest_page_size()
        pw, ph = PAGE_SIZES_PX[self.page_size]
        if self.orientation == 'landscape':
            pw, ph = ph, pw
        self.dst_w_px, self.dst_h_px = pw, ph

        # Uniform scale from source inches to destination pixels, centred on the page.
        sx = pw / (self.src_w_in * DPI)
        sy = ph / (self.src_h_in * DPI)
        self.scale = min(sx, sy)
        self.off_x = (pw - self.src_w_in * DPI * self.scale) / 2
        self.off_y = (ph - self.src_h_in * DPI * self.scale) / 2
        if abs(sx - sy) > 0.01 or abs(self.scale - 1) > 0.01:
            self.warn('Page %.2f x %.2f in does not match %s %s exactly; layout scaled by %.3f to fit.'
                      % (self.src_w_in, self.src_h_in, self.page_size, self.orientation, self.scale))

        self.name = name or layout.get('name') or 'Imported layout'

    # ---------------------------------------------------------------- helpers
    def warn(self, msg):
        self.warnings.append(msg)

    def closest_page_size(self):
        sw, sh = sorted((self.src_w_in, self.src_h_in))
        best, best_err = 'letter', float('inf')
        for key, (w, h) in PAGE_SIZES_IN.items():
            err = abs(w - sw) + abs(h - sh)
            if err < best_err:
                best, best_err = key, err
        return best

    def pt(self, points):
        """Points (font size, line width) -> Print Studio pixels."""
        return points * PT_TO_IN * DPI * self.scale

    def page_box(self, env):
        """Page-unit envelope (xmin, ymin, xmax, ymax), origin bottom-left -> x, y, w, h in px, origin top-left."""
        xmin, ymin, xmax, ymax = env
        k = self.unit_in * DPI * self.scale
        x = self.off_x + xmin * k
        y = self.off_y + (self.src_h_in / self.unit_in - ymax) * k
        return round(x), round(y), max(1, round((xmax - xmin) * k)), max(1, round((ymax - ymin) * k))

    @staticmethod
    def graphic_shape(g):
        """Geometry of a CIM graphic. Pro names the property after the graphic type: "polygon" for
        rectangles/polygons, "line" for lines, "shape" for text, "shape" or "box" for pictures."""
        g = g or {}
        return g.get('polygon') or g.get('line') or g.get('shape') or g.get('box')

    @staticmethod
    def is_upright_rectangle(geom):
        """True for a single straight-sided ring with its edges parallel to the page."""
        rings = geom.get('rings') or []
        if geom.get('curveRings') or len(rings) != 1 or len(rings[0]) != 5:
            return False
        ring = rings[0]
        tol = 1e-3 * max(abs(a[i] - b[i]) for a in ring for b in ring for i in (0, 1))
        return all(abs(a[0] - b[0]) <= tol or abs(a[1] - b[1]) <= tol for a, b in zip(ring, ring[1:]))

    @staticmethod
    def envelope(geom):
        if not geom:
            return None
        if all(k in geom for k in ('xmin', 'ymin', 'xmax', 'ymax')):
            return geom['xmin'], geom['ymin'], geom['xmax'], geom['ymax']
        pts = []
        for key in ('rings', 'paths', 'curveRings', 'curvePaths'):
            for part in geom.get(key) or []:
                for p in part:
                    if isinstance(p, list) and len(p) >= 2 and all(isinstance(v, (int, float)) for v in p[:2]):
                        pts.append(p[:2])
                    elif isinstance(p, dict):  # curve segment: take its end point
                        start = pts[-1] if pts else None
                        for kind, seg in p.items():
                            if kind == 'b' and start and len(seg) == 3:  # Bezier [end, control 1, control 2]
                                end, c1, c2 = seg
                                for t in (i / 20 for i in range(1, 20)):
                                    u = 1 - t
                                    pts.append([u**3 * start[i] + 3 * u * u * t * c1[i]
                                                + 3 * u * t * t * c2[i] + t**3 * end[i] for i in (0, 1)])
                            elif kind == 'a' and start and math.dist(start, seg[0][:2]) < 1e-9:
                                # Arc ending where it starts = full circle/ellipse:
                                # [end, centre, minor, clockwise(, rotation, semi-major axis, axis ratio)]
                                cx, cy = seg[1][:2]
                                if len(seg) >= 7:
                                    rot, major, minor = seg[4], seg[5], seg[5] * seg[6]
                                else:
                                    rot, major, minor = 0, math.dist(start, (cx, cy)), math.dist(start, (cx, cy))
                                dx = math.hypot(major * math.cos(rot), minor * math.sin(rot))
                                dy = math.hypot(major * math.sin(rot), minor * math.cos(rot))
                                pts += [[cx - dx, cy - dy], [cx + dx, cy + dy]]
                            if isinstance(seg, list) and seg and isinstance(seg[0], (int, float)):
                                pts.append(seg[:2])
                            elif isinstance(seg, list) and seg and isinstance(seg[0], list):
                                pts.append(seg[0][:2])
        if 'x' in geom and 'y' in geom:
            pts.append([geom['x'], geom['y']])
        if not pts:
            return None
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        return min(xs), min(ys), max(xs), max(ys)

    @staticmethod
    def color(cim_color, default=None):
        """CIM colour -> (#rrggbb, alpha 0-1)."""
        if not cim_color:
            return default, 1.0
        t, v = cim_color.get('type', ''), list(cim_color.get('values') or [])
        try:
            if t == 'CIMRGBColor':
                r, g, b = v[:3]
                a = v[3] if len(v) > 3 else 100
            elif t == 'CIMCMYKColor':
                c, m, y, k = [x / 100 for x in v[:4]]
                r, g, b = [255 * (1 - x) * (1 - k) for x in (c, m, y)]
                a = v[4] if len(v) > 4 else 100
            elif t == 'CIMGrayColor':
                r = g = b = v[0]
                a = v[1] if len(v) > 1 else 100
            elif t == 'CIMHSVColor':
                import colorsys
                rr, gg, bb = colorsys.hsv_to_rgb(v[0] / 360, v[1] / 100, v[2] / 100)
                r, g, b = rr * 255, gg * 255, bb * 255
                a = v[3] if len(v) > 3 else 100
            else:
                return default, 1.0
        except (ValueError, IndexError, TypeError):
            return default, 1.0
        clamp = lambda n: max(0, min(255, int(round(n))))
        return '#%02x%02x%02x' % (clamp(r), clamp(g), clamp(b)), a / 100

    def polygon_style(self, symbol):
        """CIMPolygonSymbol -> (fill dict, strokeColor, strokeWidth px)."""
        fill, stroke_color, stroke_width = {'enabled': False, 'color': '#ffffff'}, None, 0
        for layer in (symbol or {}).get('symbolLayers') or []:
            if layer.get('enable') is False:
                continue
            t = layer.get('type')
            if t == 'CIMSolidFill' and not fill['enabled']:
                c, a = self.color(layer.get('color'))
                if c and a > 0:
                    fill = {'enabled': True, 'color': c}
            elif t == 'CIMSolidStroke' and stroke_color is None:
                c, a = self.color(layer.get('color'))
                if c and a > 0 and layer.get('width', 0) > 0:
                    stroke_color, stroke_width = c, max(1, round(self.pt(layer['width'])))
        return fill, stroke_color, stroke_width

    def base(self, el, etype, box, z_hint):
        x, y, w, h = box
        return {
            'id': str(uuid.uuid4()),
            'name': el.get('name') or etype,
            'type': etype,
            'x': x, 'y': y, 'w': w, 'h': h,
            'zIndex': z_hint,
            'locked': bool(el.get('locked', False)),
            'visible': el.get('visible', True) is not False,
        }

    def add(self, item):
        item['zIndex'] = len(self.elements)
        self.elements.append(item)

    def frame_box(self, el):
        env = self.envelope(el.get('frame')) or self.envelope(self.graphic_shape(el.get('graphic')))
        return self.page_box(env) if env else None

    # ---------------------------------------------------------------- convert
    def convert(self):
        # Both CIM and Print Studio draw later entries on top, so the order carries straight over.
        for el in self.layout.get('elements') or []:
            self.convert_element(el)
        map_frames = [e for e in self.elements if e['type'] == 'mapFrame']
        if not map_frames:
            self.warn('No map frame found - add one in the widget before exporting.')
        elif len(map_frames) > 1:
            self.warn('%d map frames found; Print Studio draws the map into the first one only.' % len(map_frames))
        return {
            'id': str(uuid.uuid4()),
            'name': self.name,
            'pageSize': self.page_size,
            'orientation': self.orientation,
            'elements': self.elements,
        }

    def convert_element(self, el):
        t = el.get('type', '')
        label = '"%s" (%s)' % (el.get('name', '?'), t)

        if t == 'CIMGroupElement':
            for child in el.get('elements') or []:
                self.convert_element(child)
            return

        box = self.frame_box(el)
        if box is None:
            self.warn('Skipped %s: no position found.' % label)
            return

        if t == 'CIMMapFrame':
            item = self.base(el, 'mapFrame', box, 0)
            self.apply_frame_style(el, item)
            self.add(item)
        elif t == 'CIMMarkerNorthArrow' or 'NorthArrow' in t:
            item = self.base(el, 'northArrow', box, 0)
            c, _ = self.color(self.first_color(el), '#000000')
            item.update({'style': 'classic', 'color': c or '#000000',
                         'rotation': 0, 'syncToMapRotation': True})
            self.add(item)
        elif 'ScaleBar' in t or t == 'CIMScaleLine':
            item = self.base(el, 'scaleBar', box, 0)
            uwkid = (el.get('units') or {}).get('uwkid')
            unit = SCALEBAR_UNITS.get(uwkid, 'km')
            if uwkid not in SCALEBAR_UNITS:
                self.warn('Scale bar %s: unit WKID %s not recognised, set to km.' % (label, uwkid))
            style = 'alternating' if 'Alternating' in str(el.get('style')) else 'line'  # incl. DoubleAlternating
            item.update({'unit': unit, 'style': style})
            size = ((el.get('labelSymbol') or {}).get('symbol') or {}).get('height')
            if size:
                item['fontSize'] = max(6, round(self.pt(size)))
            self.add(item)
        elif t == 'CIMLegend':
            item = self.base(el, 'legend', box, 0)
            cols = el.get('columns')
            item.update({
                'autoFitHeight': False,
                'showTitle': bool(el.get('showTitle', True)),
                'columns': cols if cols in (1, 2, 3, 4) else 'auto',
            })
            if el.get('title') and el.get('title') != 'Legend':
                item['title'] = el['title']
            self.apply_frame_style(el, item)
            self.add(item)
        elif t == 'CIMTableFrame':
            item = self.base(el, 'attributeTable', box, 0)
            item.update({'fields': [], 'strokeColor': '#cccccc', 'strokeWidth': 1})
            self.add(item)
            self.warn('Table frame %s: choose its layer and fields in the widget.' % label)
        elif t == 'CIMGraphicElement':
            self.convert_graphic(el, box, label)
        else:
            self.warn('Skipped %s: element type not supported by Print Studio.' % label)

    def apply_frame_style(self, el, item):
        """Border/background of map frames and legends."""
        border = ((el.get('graphicFrame') or {}).get('borderSymbol') or {}).get('symbol')
        bg = ((el.get('graphicFrame') or {}).get('backgroundSymbol') or {}).get('symbol')
        _, sc, sw = self.polygon_style(border) if border else (None, None, 0)
        if not sc and border:  # border symbols are line symbols
            for layer in border.get('symbolLayers') or []:
                if layer.get('type') == 'CIMSolidStroke' and layer.get('enable', True):
                    c, a = self.color(layer.get('color'))
                    if c and a > 0 and layer.get('width', 0) > 0:
                        sc, sw = c, max(1, round(self.pt(layer['width'])))
                        break
        if sc:
            item['strokeColor'], item['strokeWidth'] = sc, sw
        if bg:
            fill, _, _ = self.polygon_style(bg)
            if fill['enabled']:
                item['fill'] = fill

    def first_color(self, el):
        """Find the first CIM colour anywhere inside an element (used for north arrows)."""
        stack = [el]
        while stack:
            node = stack.pop()
            if isinstance(node, dict):
                if node.get('type', '').endswith('Color') and 'values' in node:
                    return node
                stack.extend(node.values())
            elif isinstance(node, list):
                stack.extend(reversed(node))
        return None

    def convert_graphic(self, el, box, label):
        g = el.get('graphic') or {}
        gt = g.get('type', '')
        if el.get('rotation') and gt in ('CIMPolygonGraphic', 'CIMLineGraphic'):
            self.warn('%s is rotated %g degrees; Print Studio shapes cannot rotate, so it was placed unrotated.'
                      % (label, el['rotation']))
        symbol = (g.get('symbol') or {}).get('symbol') or {}

        if gt in ('CIMTextGraphic', 'CIMParagraphTextGraphic'):
            self.convert_text(el, g, symbol, box, label)
        elif gt == 'CIMPolygonGraphic':
            item = self.base(el, 'rect', box, 0)
            fill, sc, sw = self.polygon_style(symbol)
            item['fill'] = fill
            if sc:
                item['strokeColor'], item['strokeWidth'] = sc, sw
            item['cornerRadius'] = 0
            if not self.is_upright_rectangle(self.graphic_shape(g) or {}):
                self.warn('%s is not a rectangle; converted to its bounding box.' % label)
            self.add(item)
        elif gt == 'CIMLineGraphic':
            self.convert_line(el, g, symbol, label)
        elif gt == 'CIMPictureGraphic':
            self.convert_picture(el, g, box, label)
        else:
            self.warn('Skipped %s: graphic type %s not supported.' % (label, gt or '?'))

    def convert_text(self, el, g, symbol, box, label):
        raw = g.get('text') or ''
        text, had_dyn = clean_text(raw)
        if had_dyn:
            self.warn('Text %s contains dynamic text; replaced with placeholders, edit in the widget.' % label)

        size_pt = float(symbol.get('height', 10))
        color, _ = self.color(self.text_fill_color(symbol), '#000000')
        style = (symbol.get('fontStyleName') or '').lower()
        weight = 700 if 'bold' in style or 'black' in style or 'heavy' in style else 400
        align = {'Left': 'left', 'Center': 'center', 'Right': 'right', 'Justify': 'left'}.get(
            symbol.get('horizontalAlignment') or 'Left', 'left')
        valign = {'Top': 'top', 'Center': 'middle', 'Bottom': 'bottom', 'Baseline': 'bottom'}.get(
            symbol.get('verticalAlignment') or '', 'middle')

        # Point text has no frame size; estimate one from the text itself.
        x, y, w, h = box
        font_px = self.pt(size_pt)
        if w < 4 or h < 4:
            lines = text.split('\n') or ['']
            w = max(20, round(max(len(l) for l in lines) * font_px * 0.6))
            h = max(10, round(len(lines) * font_px * 1.25))
            if align == 'center':
                x -= w // 2
            elif align == 'right':
                x -= w
            y -= h  # CIM anchors point text at its baseline
        if g.get('type') == 'CIMParagraphTextGraphic' and not symbol.get('verticalAlignment'):
            valign = 'top'  # paragraph text flows from the top of its box

        item = self.base(el, 'text', (x, y, w, h), 0)
        item.update({
            'text': text,
            'fontFamily': symbol.get('fontFamilyName') or 'Arial',
            'fontSize': max(4, round(font_px)),
            'fontWeight': weight,
            'color': color or '#000000',
            'align': align,
            'verticalAlign': valign,
        })
        self.add(item)

    @staticmethod
    def text_fill_color(symbol):
        inner = symbol.get('symbol') or {}
        for layer in inner.get('symbolLayers') or []:
            if layer.get('type') == 'CIMSolidFill':
                return layer.get('color')
        return None

    def convert_line(self, el, g, symbol, label):
        env = self.envelope(self.graphic_shape(g))
        stroke_c, stroke_w = '#000000', 1
        for layer in symbol.get('symbolLayers') or []:
            if layer.get('type') == 'CIMSolidStroke':
                c, _ = self.color(layer.get('color'), '#000000')
                stroke_c, stroke_w = c, max(1, round(self.pt(layer.get('width', 1))))
                break
        if not env:
            self.warn('Skipped %s: line has no geometry.' % label)
            return
        x, y, w, h = self.page_box(env)
        if h <= 2:      # horizontal line
            y, h = y - stroke_w // 2, stroke_w
        elif w <= 2:    # vertical line
            x, w = x - stroke_w // 2, stroke_w
        else:
            self.warn('Skipped %s: only horizontal or vertical lines can be converted.' % label)
            return
        item = self.base(el, 'rect', (x, y, w, h), 0)
        item.update({'fill': {'enabled': True, 'color': stroke_c}, 'cornerRadius': 0})
        self.add(item)

    def convert_picture(self, el, g, box, label):
        item = self.base(el, 'image', box, 0)
        item.update({'source': 'upload', 'lockAspect': True})
        url = g.get('pictureURL') or ''
        data_url = None
        if url.startswith('data:image/png') or url.startswith('data:image/svg'):
            data_url = url
        else:
            path = g.get('sourceURL') or url
            if path and not path.startswith('data:'):
                if not os.path.isabs(path):
                    path = os.path.join(self.base_dir, path)
                data_url = self.file_to_data_url(path, label)
        if data_url and len(data_url) * 3 // 4 > MAX_IMAGE_BYTES:
            self.warn('Picture %s is over 1 MB; left empty, add it in the widget.' % label)
            data_url = None
        if data_url:
            item['url'] = data_url
        else:
            self.warn('Picture %s: image not embedded (PNG/SVG only); add it in the widget.' % label)
        self.add(item)

    def file_to_data_url(self, path, label):
        ext = os.path.splitext(path)[1].lower()
        mime = {'.png': 'image/png', '.svg': 'image/svg+xml'}.get(ext)
        if not mime or not os.path.isfile(path):
            return None
        with open(path, 'rb') as f:
            return 'data:%s;base64,%s' % (mime, base64.b64encode(f.read()).decode('ascii'))


DYN_RE = re.compile(r'<dyn\b([^>]*)/?>', re.I)
TAG_RE = re.compile(r'</?(?:BOL|ITA|UND|CLR|FNT|CHR|SUP|SUB|ACP|_BOL|_ITA)\b[^>]*>', re.I)


def clean_text(raw):
    """Strip ArcGIS text formatting tags; turn <dyn .../> tags into [placeholders]."""
    had_dyn = False

    def dyn(m):
        nonlocal had_dyn
        had_dyn = True
        attrs = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
        kind = attrs.get('type', 'dynamic')
        prop = attrs.get('property')
        return '[%s%s]' % (kind, ' ' + prop if prop else '')

    text = DYN_RE.sub(dyn, raw)
    text = TAG_RE.sub('', text)
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    return text, had_dyn


def log(msg, warning=False):
    """Print, or send to the geoprocessing messages when running inside ArcGIS Pro."""
    arcpy = sys.modules.get('arcpy')
    if arcpy is not None:
        (arcpy.AddWarning if warning else arcpy.AddMessage)(msg)
    else:
        print(msg)


def safe_filename(name):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(' .') or 'template'


def convert_pagx_file(pagx_path, out_path, name=None, page_size=None, orientation=None, base_dir=None):
    """Convert one .pagx to a Print Studio .json. Returns the output path."""
    with open(pagx_path, 'r', encoding='utf-8-sig') as f:
        cim = json.load(f)
    conv = Converter(cim, page_size, orientation, name,
                     base_dir=base_dir or os.path.dirname(os.path.abspath(pagx_path)))
    template = conv.convert()
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(template, f, indent=2)
    log('Wrote %s  (%s %s, %d elements)' % (out_path, template['pageSize'], template['orientation'], len(template['elements'])))
    for w in conv.warnings:
        log('  ! ' + w, warning=True)
    return out_path


def convert_project(aprx='CURRENT', layout_names=None, out_dir=None, page_size=None, orientation=None):
    """Convert layouts in an ArcGIS Pro project (.aprx path or 'CURRENT'). Needs arcpy.

    layout_names: list of layout names (wildcards allowed, e.g. 'A3*'); None means every layout.
    out_dir: folder for the .json files; defaults to the project's folder.
    Returns the list of files written.
    """
    import tempfile
    try:
        import arcpy
    except ImportError:
        raise RuntimeError('Reading an .aprx needs arcpy: run this with ArcGIS Pro\'s Python (propy) '
                           'or export the layout to .pagx first.')

    project = arcpy.mp.ArcGISProject(aprx)
    project_dir = os.path.dirname(project.filePath)
    out_dir = out_dir or project_dir
    os.makedirs(out_dir, exist_ok=True)

    layouts = []
    for pattern in (layout_names or ['*']):
        for layout in project.listLayouts(pattern):
            if layout.name not in [l.name for l in layouts]:
                layouts.append(layout)
    if not layouts:
        raise RuntimeError('No layouts in %s match %s.' % (project.filePath, layout_names or 'any name'))

    written = []
    with tempfile.TemporaryDirectory() as tmp:
        for i, layout in enumerate(layouts):
            pagx = os.path.join(tmp, '%d.pagx' % i)
            layout.exportToPAGX(pagx)
            out = os.path.join(out_dir, safe_filename(layout.name) + '.print-studio.json')
            written.append(convert_pagx_file(pagx, out, layout.name, page_size, orientation, base_dir=project_dir))
    return written


def main(argv=None):
    p = argparse.ArgumentParser(description='Convert ArcGIS Pro layouts (.pagx, .aprx or CURRENT) to Print Studio templates (.json).')
    p.add_argument('source', help='Layout file (.pagx), project (.aprx), or CURRENT inside ArcGIS Pro')
    p.add_argument('-o', '--output', help='Output .json path, for a .pagx (default: next to the .pagx)')
    p.add_argument('--out-dir', help='Output folder, for an .aprx (default: the project folder)')
    p.add_argument('--layout', action='append', help='Layout name in the .aprx (repeatable, wildcards allowed; default: all)')
    p.add_argument('--name', help='Template name shown in the widget, for a .pagx (default: the layout name)')
    p.add_argument('--page-size', choices=sorted(PAGE_SIZES_PX), help='Force a page size (default: closest match)')
    p.add_argument('--orientation', choices=['portrait', 'landscape'], help='Force orientation (default: from the layout)')
    args = p.parse_args(argv)

    if args.source.upper() == 'CURRENT' or args.source.lower().endswith('.aprx'):
        convert_project(args.source, args.layout, args.out_dir, args.page_size, args.orientation)
    else:
        out = args.output or os.path.splitext(args.source)[0] + '.print-studio.json'
        convert_pagx_file(args.source, out, args.name, args.page_size, args.orientation)
    return 0


if __name__ == '__main__':
    sys.exit(main())
