-- AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-11

local first_section = true

local function latex_escape(text)
  local escapes = {
    ["\\"] = "\\textbackslash{}", ["{"] = "\\{", ["}"] = "\\}",
    ["%"] = "\\%", ["$"] = "\\$", ["&"] = "\\&", ["#"] = "\\#",
    ["_"] = "\\_", ["^"] = "\\textasciicircum{}", ["~"] = "\\textasciitilde{}",
  }
  return text:gsub("[\\{}%%$&#_^~]", escapes)
end

local function latex_label(label)
  return latex_escape(label:gsub("<br/>", "\n")):gsub("\n", "\\\\")
end

local function resolve_resource(rel_path)
  for _, base in ipairs(PANDOC_STATE.resource_path) do
    local candidate = pandoc.path.normalize(pandoc.path.join({base, rel_path}))
    local fh = io.open(candidate, "rb")
    if fh then
      fh:close()
      return candidate
    end
  end
  return rel_path
end

local function rasterize_svg(svg_rel, tag)
  local svg_abs = resolve_resource(svg_rel)
  local tmp_root = os.getenv("TMPDIR") or "/var/tmp"
  local out_dir = pandoc.path.join({tmp_root, "pandoc_svg_cache"})
  pandoc.system.make_directory(out_dir, true)
  local out_png = pandoc.path.join({out_dir, (tag or "svg") .. "_rendered.png"})
  local script = table.concat({
    "import os, re, sys, subprocess, urllib.parse",
    "from PIL import Image, ImageChops",
    "svg_abs, out_png = [line.rstrip('\\n') for line in sys.stdin.read().splitlines()[:2]]",
    "txt = open(svg_abs, encoding='utf-8', errors='ignore').read(8192)",
    "mw = re.search(r'width=\"([0-9.]+)', txt)",
    "mh = re.search(r'height=\"([0-9.]+)', txt)",
    "w = int(float(mw.group(1))) if mw else 1600",
    "h = int(float(mh.group(1))) if mh else 1000",
    "scale = 3 if max(w, h) < 1200 else 1",
    "url = 'file://' + urllib.parse.quote(svg_abs)",
    "chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'",
    "cmd = [chrome, '--headless', '--disable-gpu', '--hide-scrollbars',",
    "       f'--force-device-scale-factor={scale}', f'--window-size={w},{h + 40}',",
    "       f'--screenshot={out_png}', url]",
    "subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)",
    "im = Image.open(out_png).convert('RGB')",
    "bg = Image.new('RGB', im.size, (255, 255, 255))",
    "bbox = ImageChops.difference(im, bg).getbbox()",
    "if bbox:",
    "    pad = 18",
    "    im = im.crop((max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(im.width, bbox[2] + pad), min(im.height, bbox[3] + pad)))",
    "im.save(out_png, 'PNG')",
  }, "\n")
  pandoc.pipe("python3", {"-c", script}, svg_abs .. "\n" .. out_png .. "\n")
  return out_png
end

local function CodeBlock(block)
  if not block.classes:includes("mermaid") then
    return nil
  end

  local source = block.text:match("^flowchart LR%s*\n(.*)$")
  if not source then
    error('Use a linear Mermaid chain: flowchart LR followed by A["label"] --> B["label"].')
  end
  local labels = {}
  while source:match("%S") do
    local _, label, next_position = source:match('^%s*([%w_]+)%["([^"]+)"%]%s*()')
    if not label then
      error("Unsupported Mermaid node; use quoted labels and <br/> for line breaks.")
    end
    labels[#labels + 1] = latex_label(label)
    source = source:sub(next_position)
    if source ~= "" then
      local arrow_end = source:match("^%-%->%s*()")
      if not arrow_end then
        error("The PDF renderer supports linear Mermaid chains connected with -->.")
      end
      source = source:sub(arrow_end)
      if not source:match("%S") then
        error("A Mermaid arrow must be followed by a node.")
      end
    end
  end

  local lines = {"\\begin{center}", "\\begin{tikzpicture}[x=0.34\\linewidth,y=-6em]"}
  for i, label in ipairs(labels) do
    local row = math.floor((i - 1) / 3)
    local column = (i - 1) % 3
    if row % 2 == 1 then
      column = 2 - column
    end
    lines[#lines + 1] = string.format("\\node[flowstep] (n%d) at (%d,%d) {%s};", i, column, row, label)
    if i > 1 then
      local from, to = "east", "west"
      if (i - 1) % 3 == 0 then
        from, to = "south", "north"
      elseif row % 2 == 1 then
        from, to = "west", "east"
      end
      lines[#lines + 1] = string.format("\\draw[flowarrow] (n%d.%s) -- (n%d.%s);", i - 1, from, i, to)
    end
  end
  lines[#lines + 1] = "\\end{tikzpicture}"
  lines[#lines + 1] = "\\end{center}"
  return pandoc.RawBlock("latex", table.concat(lines, "\n"))
end

local function Header(header)
  if header.level == 3 and header.content[1] and header.content[1].t == "Str"
      and header.content[1].text:match("^第.+章$") then
    header.content[2] = pandoc.RawInline("latex", "\\enspace{}")
  end
  if header.level ~= 1 then
    return header
  end

  if first_section then
    first_section = false
    return {pandoc.RawBlock("latex", "\\clearpage"), header}
  end
  return header
end

local function Link(link)
  if link.target:match("%.md$") then
    return link.content
  end
  return nil
end

local function render_fullwidth_image(src, caption)
  if src:lower():match("%.svg$") then
    local png_path = rasterize_svg(src, "arch")
    local cap_line = ""
    if caption ~= "" and not caption:lower():match("%.svg$") then
      cap_line = string.format("\\par\\vspace{0.4em}{\\small %s}", latex_escape(caption))
    end
    local tex = string.format(
      "\\begin{center}\\includegraphics[width=0.96\\linewidth,height=0.45\\textheight,keepaspectratio]{%s}%s\\end{center}",
      png_path, cap_line)
    return pandoc.RawBlock("latex", tex)
  end
  return nil
end

local function Figure(fig)
  local imgs = {}
  fig:walk({
    Image = function(img)
      imgs[#imgs + 1] = img
    end
  })
  if #imgs == 1 then
    local caption = pandoc.utils.stringify(fig.caption.long or {})
    if caption == "" then
      caption = pandoc.utils.stringify(imgs[1].caption or {})
    end
    return render_fullwidth_image(imgs[1].src, caption)
  end
  return nil
end

local function Para(paragraph)
  if paragraph.content[1] and paragraph.content[1].t == "Strong"
      and pandoc.utils.stringify(paragraph.content[1]):match("^第.+条$") then
    paragraph.content[2] = pandoc.RawInline("latex", "\\enspace{}")
    return paragraph
  end
  if #paragraph.content ~= 1 then
    return nil
  end

  local inline = paragraph.content[1]
  if inline.t == "Image" then
    return render_fullwidth_image(inline.src, pandoc.utils.stringify(inline.caption))
  end

  if inline.t == "Link" and inline.target:match("^界面设计附录图/") then
    return {}
  end

  if inline.t == "Code" then
    return pandoc.CodeBlock(inline.text, pandoc.Attr("", {"text"}))
  end
  if inline.t == "Strong" then
    return {
      pandoc.RawBlock("latex", "\\Needspace{4\\baselineskip}"),
      paragraph,
    }
  end
end

local function Table(tbl)
  if #tbl.colspecs == 6 then
    local widths = {0.14, 0.11, 0.16, 0.10, 0.18, 0.31}
    for idx, spec in ipairs(tbl.colspecs) do
      tbl.colspecs[idx] = {spec[1], widths[idx]}
    end
  end
  return tbl:walk({
    Code = function(code)
      local escaped = latex_escape(code.text)
        :gsub("\\_", "\\_\\allowbreak{}")
        :gsub(",", ",\\allowbreak{}")
        :gsub("|", "|\\allowbreak{}")
        :gsub("%(", "(\\allowbreak{}")
      return pandoc.RawInline("latex", "\\texttt{" .. escaped .. "}")
    end
  })
end

local function extract_ui_image(block)
  if block.t == "Figure" then
    local imgs = {}
    block:walk({ Image = function(img) imgs[#imgs + 1] = img end })
    if #imgs == 1 and imgs[1].src:match("^界面设计附录图/") then
      local cap = pandoc.utils.stringify(block.caption.long or {})
      if cap == "" then cap = pandoc.utils.stringify(imgs[1].caption or {}) end
      return imgs[1].src, cap
    end
  elseif block.t == "Para" and #block.content == 1 and block.content[1].t == "Image" then
    local img = block.content[1]
    if img.src:match("^界面设计附录图/") then
      return img.src, pandoc.utils.stringify(img.caption or {})
    end
  end
  return nil, nil
end

local function table_to_tabular(tbl)
  local lines = {
    "{\\footnotesize\\setlength{\\tabcolsep}{3.5pt}\\renewcommand{\\arraystretch}{1.20}",
    "\\begin{tabular}{@{}p{0.20\\linewidth}p{0.41\\linewidth}p{0.34\\linewidth}@{}}",
    "\\toprule"
  }
  local function render_rows(rows)
    local out = {}
    for _, row in ipairs(rows) do
      local cells = {}
      for _, cell in ipairs(row.cells) do
        local tex = pandoc.write(pandoc.Pandoc(cell.contents), "latex")
        tex = tex:gsub("^[ \t\r\n]+", ""):gsub("[ \t\r\n]+$", ""):gsub("[\r\n]+", " ")
        cells[#cells + 1] = tex
      end
      out[#out + 1] = table.concat(cells, " & ") .. " \\\\"
    end
    return out
  end
  if tbl.head and tbl.head.rows and #tbl.head.rows > 0 then
    for _, r in ipairs(render_rows(tbl.head.rows)) do
      lines[#lines + 1] = r
    end
    lines[#lines + 1] = "\\midrule"
  end
  for _, body in ipairs(tbl.bodies or {}) do
    for _, r in ipairs(render_rows(body.body or {})) do
      lines[#lines + 1] = r
    end
  end
  lines[#lines + 1] = "\\bottomrule"
  lines[#lines + 1] = "\\end{tabular}}"
  return pandoc.RawBlock("latex", "\\par\\vspace{0.35em}\\noindent" .. table.concat(lines, "\n"))
end

local function Pandoc(document)
  local directory = pandoc.path.directory(PANDOC_STATE.output_file)
  pandoc.system.make_directory(directory, true)

  -- Transform teammate's database design section into Appendix (Landscape ER SVG + Portrait Tables)
  local expanded = pandoc.Blocks({})
  local in_db_appendix = false
  for _, block in ipairs(document.blocks) do
    if block.t == "Header" then
      local htxt = pandoc.utils.stringify(block.content)
      if block.level == 1 and htxt:find("数据库设计", 1, true) and not htxt:match("^3 ") then
        in_db_appendix = true
        local er_png = rasterize_svg("03_1数据库ER图.svg", "er_v2")
        expanded:insert(pandoc.RawBlock("latex", "\\begin{landscape}\\thispagestyle{empty}"))
        expanded:insert(pandoc.Header(1, pandoc.Inlines({pandoc.Str("附录"), pandoc.RawInline("latex", "\\enspace{}"), pandoc.Str("数据库设计")}), pandoc.Attr("appendix-database")))
        expanded:insert(pandoc.Header(2, pandoc.Inlines("1 数据库 ER 图"), pandoc.Attr("appendix-er")))
        expanded:insert(pandoc.RawBlock("latex", string.format(
          "\\begin{center}\\includegraphics[width=0.98\\linewidth,height=0.74\\textheight,keepaspectratio]{%s}\\par\\vspace{0.35em}{\\small 图 附-1 语音打卡微信小程序数据库概念 ER 图}\\end{center}",
          er_png)))
        expanded:insert(pandoc.RawBlock("latex", "\\end{landscape}"))
        expanded:insert(pandoc.RawBlock("latex", "\\markboth{附录\\enspace{}数据库设计}{附录\\enspace{}数据库设计}\\fancyhead[L]{\\small\\nouppercase{\\leftmark}}\\fancyhead[R]{\\small\\thepage}"))
        expanded:insert(pandoc.Header(2, pandoc.Inlines("2 关系表结构与字段说明"), pandoc.Attr("appendix-tables")))
      elseif in_db_appendix and block.level == 2 and htxt == "关系表结构与字段说明" then
        -- Already emitted above so AI说明 sits cleanly under section 2
      elseif in_db_appendix and block.level == 3 and block.content[1] and block.content[1].t == "Str" then
        block.content[1].text = block.content[1].text:gsub("^1%.(%d+)", "2.%1")
        expanded:insert(block)
      else
        expanded:insert(block)
      end
    else
      expanded:insert(block)
    end
  end

  -- Pair UI screenshots on the left with vertically balanced content on the right + 1 full blank line below
  local paired = pandoc.Blocks({})
  local idx = 1
  local n = #expanded
  while idx <= n do
    local block = expanded[idx]
    local ui_src, ui_cap = extract_ui_image(block)
    if ui_src then
      local resolved = resolve_resource(ui_src)
      local cap_tex = ui_cap ~= "" and string.format("\\par\\vspace{0.28em}{\\footnotesize %s}", latex_escape(ui_cap)) or ""
      local b1 = expanded[idx + 1]
      local b2 = expanded[idx + 2]
      local is_long = ui_src:match("04%-任务详情与语音打卡") ~= nil

      local prev_is_header = (idx > 1 and expanded[idx - 1].t == "Header")
      if b1 and b1.t == "Para" and b2 and b2.t == "Table" then
        local lw = is_long and "0.26\\linewidth" or "0.275\\linewidth"
        local rw = is_long and "0.70\\linewidth" or "0.685\\linewidth"
        local mh = is_long and "0.66\\textheight" or "0.43\\textheight"
        local pre_break = prev_is_header and "\\nopagebreak[4]" or "\\Needspace{18\\baselineskip}"
        local open_tex = string.format(
          "%s\\par\\vspace{0.5em}\\noindent"
          .. "\\begin{minipage}[c]{%s}\\centering\\includegraphics[width=\\linewidth,height=%s,keepaspectratio]{%s}%s\\end{minipage}"
          .. "\\hfill\\begin{minipage}[c]{%s}\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{0.4em}",
          pre_break, lw, mh, resolved, cap_tex, rw)
        paired:insert(pandoc.RawBlock("latex", open_tex))
        paired:insert(b1)
        paired:insert(table_to_tabular(b2))
        local consumed = 2
        if is_long and expanded[idx + 3] and expanded[idx + 3].t == "Para" then
          paired:insert(pandoc.RawBlock("latex", "\\par\\vspace{0.35em}\\setlength{\\parindent}{2\\ccwd}"))
          paired:insert(expanded[idx + 3])
          consumed = 3
        end
        paired:insert(pandoc.RawBlock("latex", "\\end{minipage}\\par\\vspace{1.35\\baselineskip}"))
        idx = idx + 1 + consumed
      else
        local pre_break = prev_is_header and "\\nopagebreak[4]" or "\\Needspace{12\\baselineskip}"
        local open_tex = string.format(
          "%s\\par\\vspace{0.5em}\\noindent"
          .. "\\begin{minipage}[c]{0.23\\linewidth}\\centering\\includegraphics[width=\\linewidth,height=0.29\\textheight,keepaspectratio]{%s}%s\\end{minipage}"
          .. "\\hfill\\begin{minipage}[c]{0.73\\linewidth}\\setlength{\\parindent}{2\\ccwd}\\setlength{\\parskip}{0.45em}",
          pre_break, resolved, cap_tex)
        paired:insert(pandoc.RawBlock("latex", open_tex))
        local j = idx + 1
        while j <= n and expanded[j].t == "Para" and not extract_ui_image(expanded[j]) do
          paired:insert(expanded[j])
          j = j + 1
        end
        paired:insert(pandoc.RawBlock("latex", "\\end{minipage}\\par\\vspace{1.35\\baselineskip}"))
        idx = j
      end
    else
      paired:insert(block)
      idx = idx + 1
    end
  end

  local blocks = pandoc.Blocks({})
  local in_landscape = false
  for i, block in ipairs(paired) do
    if block.t == "RawBlock" and block.text:find("\\begin{landscape}", 1, true) then
      in_landscape = true
    elseif block.t == "RawBlock" and block.text == "\\end{landscape}" then
      in_landscape = false
    end

    if not in_landscape and block.t == "Header" and (i == 1 or paired[i - 1].t ~= "Header") then
      local next_index = i + 1
      while paired[next_index] and paired[next_index].t == "Header" do
        next_index = next_index + 1
      end
      local lines = 2 * (next_index - i) + 5
      local following = paired[next_index]
      local after_paragraph = paired[next_index + 1]
      if following and following.t == "RawBlock" and following.text:find("\\includegraphics", 1, true) then
        if following.text:find("0.66\\textheight", 1, true) then
          lines = lines + 26
        else
          lines = lines + 18
        end
      elseif following and (following.t == "Table" or
          (following.t == "Para" and after_paragraph and after_paragraph.t == "Table")) then
        lines = lines + 5
      elseif following and following.t == "CodeBlock" then
        lines = lines + 7
      end
      blocks:insert(pandoc.RawBlock("latex", "\\Needspace{" .. lines .. "\\baselineskip}"))
    end

    local following = paired[i + 1]
    if block.t == "Para" and following and following.t == "RawBlock"
        and following.text:find("\\begin{tikzpicture}", 1, true) then
      local _, nodes = following.text:gsub("\\node%[flowstep%]", "")
      local lines = 4 * math.ceil(nodes / 3) + 2
      blocks:insert(pandoc.RawBlock("latex", "\\Needspace{" .. lines .. "\\baselineskip}"))
    elseif block.t == "Para" and following
        and (following.t == "OrderedList" or following.t == "BulletList") then
      blocks:insert(pandoc.RawBlock("latex", "\\Needspace{4\\baselineskip}"))
    end
    blocks:insert(block)
  end

  document.blocks = blocks
  return document
end

return {
  {
    CodeBlock = CodeBlock,
    Header = Header,
    Link = Link,
    Figure = Figure,
    Para = Para,
    Table = Table,
  },
  {
    Pandoc = Pandoc,
  }
}
