-- AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-11

local first_section = true
local appendix = false
local appendix_section = 0

local function latex_label(label)
  local escapes = {
    ["\\"] = "\\textbackslash{}", ["{"] = "\\{", ["}"] = "\\}",
    ["%"] = "\\%", ["$"] = "\\$", ["&"] = "\\&", ["#"] = "\\#",
    ["_"] = "\\_", ["^"] = "\\textasciicircum{}", ["~"] = "\\textasciitilde{}",
  }
  return label:gsub("<br/>", "\n")
    :gsub("[\\{}%%$&#_^~]", escapes):gsub("\n", "\\\\")
end

function CodeBlock(block)
  if not block.classes:includes("mermaid") then
    return nil
  end

  -- Render linear Mermaid chains as vector diagrams, wrapping after three nodes.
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

function Header(header)
  if header.level == 1 and pandoc.utils.stringify(header.content) == "AGENTS.md" then
    appendix = true
    header.content = pandoc.Inlines("附录 A AI 协作与留痕规范（AGENTS.md）")
    header.identifier = "appendix-agents"
    return {pandoc.RawBlock("latex", "\\clearpage"), header}
  end
  if appendix and header.level == 2 then
    appendix_section = appendix_section + 1
    header.content:insert(1, pandoc.Str("A." .. appendix_section .. " "))
  end
  if header.level == 3 and header.content[1].t == "Str"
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

function Para(paragraph)
  if paragraph.content[1] and paragraph.content[1].t == "Strong"
      and pandoc.utils.stringify(paragraph.content[1]):match("^第.+条$") then
    paragraph.content[2] = pandoc.RawInline("latex", "\\enspace{}")
    return paragraph
  end
  if #paragraph.content ~= 1 then
    return nil
  end

  local inline = paragraph.content[1]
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

function Link(link)
  if link.target == "../../AGENTS.md" then
    link.target = "#appendix-agents"
    return link
  end
end

function Pandoc(document)
  local directory = pandoc.path.directory(PANDOC_STATE.output_file)
  pandoc.system.make_directory(directory, true)

  local blocks = pandoc.Blocks({})
  for i, block in ipairs(document.blocks) do
    if block.t == "Header" and (i == 1 or document.blocks[i - 1].t ~= "Header") then
      local next_index = i + 1
      while document.blocks[next_index] and document.blocks[next_index].t == "Header" do
        next_index = next_index + 1
      end
      local lines = 2 * (next_index - i) + 4
      local following = document.blocks[next_index]
      local after_paragraph = document.blocks[next_index + 1]
      if following and (following.t == "Table" or
          (following.t == "Para" and after_paragraph and after_paragraph.t == "Table")) then
        lines = lines + 4
      end
      blocks:insert(pandoc.RawBlock("latex", "\\Needspace{" .. lines .. "\\baselineskip}"))
    end

    local following = document.blocks[i + 1]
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
