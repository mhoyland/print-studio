# -*- coding: utf-8 -*-
"""
ArcGIS Pro Python toolbox: export layouts to Print Studio templates (.json).

Keep this file in the same folder as pagx_to_print_studio.py. In ArcGIS Pro:
Catalog pane > Toolboxes > Add Toolbox > PrintStudio.pyt, then open
"Export Layouts to Print Studio".
"""
import importlib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import arcpy  # noqa: E402
import pagx_to_print_studio as converter  # noqa: E402

CLOSEST = 'Closest match'
FROM_LAYOUT = 'From layout'


class Toolbox(object):
    def __init__(self):
        self.label = 'Print Studio'
        self.alias = 'printstudio'
        self.tools = [ExportLayouts]


class ExportLayouts(object):
    def __init__(self):
        self.label = 'Export Layouts to Print Studio'
        self.description = ('Converts ArcGIS Pro layouts to Print Studio template files (.json) '
                            'that can be loaded with the widget\'s Import template button.')
        self.canRunInBackground = False  # needed to read the CURRENT project

    def getParameterInfo(self):
        project = arcpy.Parameter(
            displayName='Project (leave empty for the current project)', name='project',
            datatype='DEFile', parameterType='Optional', direction='Input')
        project.filter.list = ['aprx']

        layouts = arcpy.Parameter(
            displayName='Layouts (leave empty for all)', name='layouts',
            datatype='GPString', parameterType='Optional', direction='Input', multiValue=True)
        layouts.filter.type = 'ValueList'

        out_dir = arcpy.Parameter(
            displayName='Output folder', name='out_dir',
            datatype='DEFolder', parameterType='Required', direction='Input')

        page_size = arcpy.Parameter(
            displayName='Page size', name='page_size',
            datatype='GPString', parameterType='Optional', direction='Input')
        page_size.filter.type = 'ValueList'
        page_size.filter.list = [CLOSEST, 'letter', 'tabloid', 'a4', 'a3']
        page_size.value = CLOSEST

        orientation = arcpy.Parameter(
            displayName='Orientation', name='orientation',
            datatype='GPString', parameterType='Optional', direction='Input')
        orientation.filter.type = 'ValueList'
        orientation.filter.list = [FROM_LAYOUT, 'portrait', 'landscape']
        orientation.value = FROM_LAYOUT

        return [project, layouts, out_dir, page_size, orientation]

    def updateParameters(self, parameters):
        project, layouts = parameters[0], parameters[1]
        if project.altered or not layouts.filter.list:
            try:
                aprx = arcpy.mp.ArcGISProject(project.valueAsText or 'CURRENT')
                layouts.filter.list = sorted(l.name for l in aprx.listLayouts())
            except Exception:
                layouts.filter.list = []
        return

    def execute(self, parameters, messages):
        importlib.reload(converter)  # pick up edits to the converter without restarting Pro
        aprx = parameters[0].valueAsText or 'CURRENT'
        names = parameters[1].values or None
        out_dir = parameters[2].valueAsText
        page_size = parameters[3].valueAsText
        orientation = parameters[4].valueAsText
        written = converter.convert_project(
            aprx, names, out_dir,
            None if page_size in (None, CLOSEST) else page_size,
            None if orientation in (None, FROM_LAYOUT) else orientation)
        arcpy.AddMessage('%d template(s) written to %s' % (len(written), out_dir))
