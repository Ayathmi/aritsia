type Guide = {
  selectors: string[]
  operations: Record<string, string[]>
  notes: string[]
}

// Static help is fetched per format so the same command catalog does not consume context on every turn.
export const OFFICE_EDITING_GUIDES: Record<string, Guide> = {
  xlsx: {
    selectors: [
      '{kind:"overview",offset:0} lists sheets and dimensions.',
      '{kind:"sheet",sheet:"Sheet",offset:0} lists merges, tables, validations, filters, charts and images.',
      '{kind:"cells",sheet:"Sheet",range:"A1:D20",include_styles:true,include_comments:true,offset:0} reads cell values/formulas.',
      '{kind:"names",offset:0} reads workbook-level names. Add sheet:"Sheet" for sheet-level names.'
    ],
    operations: {
      sheets: [
        'add_sheet(sheet,position?), rename_sheet(sheet,name), duplicate_sheet(sheet,name), move_sheet(sheet,position), delete_sheet(sheet)',
        'activate_sheet(sheet), set_sheet_state(sheet,state:visible|hidden|veryHidden)'
      ],
      values: [
        'set_cell(sheet,cell,value), set_formula(sheet,cell,formula), clear_cell(sheet,cell)',
        'set_range(sheet,range,values), set_range_formulas(sheet,range,values) use rectangular matrices. A null value clears a cell.',
        'fill_formula(sheet,range,formula) translates the formula from the first cell. clear_range(sheet,range,mode?:content|format|all)',
        'copy_range(sheet,range,target,target_sheet?,overwrite?,translate_formulas?), move_range(sheet,range,target,overwrite?,translate_formulas?)',
        'sort_range(sheet,range,header?,keys?:[{column:1,descending:false}]) uses columns relative to the range.',
        'replace_text(sheet,range,query,text,case_sensitive?), set_cell_date(sheet,cell,value:ISO date/timestamp), set_cell_comment(sheet,cell,text|null,author?), set_cell_link(sheet,cell,url|null,text?)'
      ],
      layout: [
        'format_range(sheet,range,style:{font?,fill?,border?,alignment?,number_format?}). Fill is hex. Font fields are name/size/bold/italic/underline/strike/color. Alignment fields are horizontal/vertical/wrap/shrink/rotation/indent.',
        'Border sides are left/right/top/bottom/diagonal and accept a style string or {style,color}.',
        'merge_cells(sheet,range,overwrite?), unmerge_cells(sheet,range)',
        'insert_rows, delete_rows, insert_columns, delete_columns each take sheet,index,count?.',
        'set_row(sheet,row,height?,hidden?), set_column(sheet,column,width?,hidden?)',
        'set_view(sheet,freeze_panes?,show_grid_lines?,zoom?), set_print(sheet,range?,orientation?)'
      ],
      data: [
        'set_filter(sheet,range?,criteria?:[{column:1,values:["Active"]}]), add_table(sheet,range,name,style?), remove_table(sheet,name)',
        'define_name(name,sheet,range,scope_sheet?), delete_name(name,scope_sheet?)',
        'add_validation(sheet,range,kind,formula1?,formula2?,choices?,operator?,allow_blank?). List validation can take choices.',
        'remove_validation(sheet,range), add_conditional_format(sheet,range,kind:formula|cell|color_scale,formula?,formula2?,operator?,color?,low_color?,high_color?), remove_conditional_format(sheet,range)'
      ],
      visuals: [
        'add_chart(sheet,range,target,kind:column|bar|line|area|pie|doughnut|scatter,header?,categories?,title?,x_title?,y_title?,legend?)',
        'remove_chart(sheet,index), add_image(sheet,target,image_attachment_id,width_px?,height_px?), remove_image(sheet,index)'
      ]
    },
    notes: [
      'All cell addresses use A1 notation. Coordinates such as target are single cells. Indices are 1-based and read offsets are 0-based.',
      'Formulas reference workbook data and are recalculated by the spreadsheet application when opened.',
      'Structural row/column edits can be refused when the workbook contains objects whose dependencies would otherwise break. Read the current file before retrying with scoped range edits.'
    ]
  },
  docx: {
    selectors: [
      '{kind:"overview"} gives document structure. Other kinds are blocks, paragraphs, tables, table, styles, sections, images and search.',
      'Use paragraph, table, row, column, include_runs, query, case_sensitive and offset when selecting detailed content.',
      'Optional scope is {part:"body"|"header"|"footer"|"first_page_header"|"first_page_footer"|"even_page_header"|"even_page_footer", section?:1, cells?:[{table:1,row:1,column:1}]}.'
    ],
    operations: {
      text: [
        'append_paragraph(text,style?,scope?,format?), insert_paragraph(paragraph,text,format?,scope?), delete_paragraph(paragraph,scope?), format_paragraph(paragraph,format,scope?)',
        'set_paragraph(paragraph,text,index_mode:"all",scope?,format?), replace_text(query,text,case_sensitive?,whole_word?,max_replacements?,include_tables?,scope?)',
        'append_run(paragraph,text,format?,scope?), insert_run(paragraph,run,text,format?,scope?), set_run(paragraph,run,text,format?,scope?), delete_run(paragraph,run,scope?), format_run(paragraph,run,format,scope?)',
        'move_block(block,to_block,after?,scope?)',
        'insert_break(paragraph?,break_type:line|page|column,scope?), insert_hyperlink(paragraph?,url,text,scope?), insert_field(paragraph?,field:page|num_pages|section|title|author,text?,scope?)',
        'Paragraph format supports style, alignment, space_before_pt, space_after_pt, left_indent_pt, right_indent_pt, first_line_indent_pt, line_spacing or line_height_pt, keep_with_next, keep_together, page_break_before and widow_control.',
        'Run format supports style, font, east_asia_font, size_pt, color, bold, italic, underline, strike, small_caps, all_caps, superscript, subscript and highlight.'
      ],
      tables: [
        'insert_table(rows?,columns?,values?,block?,after?,scope?,format?:{style,alignment,autofit,column_widths_pt}), delete_table(table,scope?), format_table(table,format,scope?)',
        'insert_table_rows(table,row?,count?,values?,scope?), delete_table_rows(table,row,count?,scope?), insert_table_columns(table,column?,count?,width_pt?,scope?), delete_table_columns(table,column,count?,scope?)',
        'set_table_cell(table,row,column,text,scope?), merge_table_cells(table,row,column,to_row,to_column,scope?), format_table_cell(table,row,column,format,scope?), format_table_row(table,row,format,scope?)'
      ],
      document: [
        'insert_image(paragraph?,image_attachment_id,format?,scope?), replace_image(paragraph,image,image_attachment_id,format?,scope?), format_image(paragraph,image,format,scope?), delete_image(paragraph,image,scope?)',
        'upsert_style(style,style_kind,base_style?,format:{font?,paragraph?,quick_style?,next_style?})',
        'add_section(format?), set_section(section,format), set_document_settings(format:{odd_even_headers}), set_document_properties(properties)',
        'Section format supports width_pt,height_pt,orientation,start_type,top_margin_pt,bottom_margin_pt,left_margin_pt,right_margin_pt,header_distance_pt,footer_distance_pt,gutter_pt,different_first_page,linked_to_previous,page_number_start,column_count,column_spacing_pt,column_separator.'
      ]
    },
    notes: [
      'Indices are 1-based and read offsets are 0-based. Use index_mode:"all" with paragraph indices from the structured reader. The original set_paragraph convention counts nonempty paragraphs.',
      'Page, paragraph, and image dimensions are expressed in points. Image format supports width_pt,height_pt,alt_text,title.'
    ]
  },
  pptx: {
    selectors: [
      '{} lists slide IDs, layouts and slide dimensions.',
      '{slide_id:256,offset:0} lists slide objects. {slide:1,shape_id:2} targets a shape.',
      'Select shape, shape_id, row, or column as needed. The reader exposes slide_id and shape_id for stable targeting.'
    ],
    operations: {
      slides: [
        'append_slide(title,text), insert_slide(position,layout?,title?,text?), move_slide(slide|slide_id,position), delete_slide(slide|slide_id)',
        'set_slide_title(slide|slide_id,title), set_notes(slide|slide_id,text), set_slide_background(slide|slide_id,fill_color|inherit)'
      ],
      shapes: [
        'On a slide: add_textbox(left_pt,top_pt,width_pt,height_pt,text), add_shape(kind,left_pt,top_pt,width_pt,height_pt,text?), add_image(image_attachment_id,left_pt,top_pt,width_pt?,height_pt?)',
        'set_shape_geometry(shape|shape_id,left_pt?,top_pt?,width_pt?,height_pt?,rotation?), set_shape_style(shape|shape_id,style:{fill_color?,line_color?,line_width_pt?}), set_shape_z_order(shape|shape_id,position), delete_shape(shape|shape_id)'
      ],
      text_and_tables: [
        'set_shape_text(shape|shape_id,text), set_text_style(shape|shape_id,paragraph?,run?,style), set_run_text(shape|shape_id,paragraph,run,text), append_shape_paragraph(shape|shape_id,text,style?)',
        'Text style fields include font_name,font_size_pt,color,bold,italic,underline,alignment.',
        'add_table(rows,columns,left_pt,top_pt,width_pt,height_pt,values?), set_table_cell(shape|shape_id,row,column,text?,style?), merge_table_cells(shape|shape_id,row,column,end_row,end_column)'
      ],
      charts: [
        'add_chart(chart_type,left_pt,top_pt,width_pt,height_pt,categories,series,title?,legend?,name?), replace_chart_data(shape|shape_id,categories,series,title?,legend?)',
        'chart_type supports column, stacked_column, bar, stacked_bar, line, line_markers, area, pie and doughnut. Use categories:[text] and series:[{name,values:[number|null]}] with matching lengths.'
      ]
    },
    notes: [
      'Every slide edit selects slide (1-based) or slide_id. Every existing shape edit selects shape (1-based) or shape_id.',
      'Geometry is in points and rotation is in degrees. Offsets are 0-based. Some referenced slides cannot be removed without breaking links.'
    ]
  },
  pdf: {
    selectors: ['Use inspect_office_doc or render_office_screenshots for PDF.'],
    operations: {
      pages: [
        'rotate_page(page,degrees), add_text_annotation(page,rect,text), set_form_field(page,field,text)',
        'Annotation rectangles are [left,bottom,right,top] in PDF points. Page numbers are 1-based.'
      ]
    },
    notes: ['PDF operations edit existing pages and form fields.']
  }
}
