-- AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-11

local first_section = true

function Header(header)
  if header.level ~= 1 then
    return nil
  end

  local spacing = "\\Needspace{8\\baselineskip}"
  if first_section then
    spacing = "\\clearpage"
    first_section = false
  end
  return {pandoc.RawBlock("latex", spacing), header}
end

function Para(paragraph)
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

function Pandoc(document)
  local directory = pandoc.path.directory(PANDOC_STATE.output_file)
  pandoc.system.make_directory(directory, true)
  return document
end
