export function formatStudyLabel(value) {
  const words = String(value ?? "").trim().split(/\s+/).filter(Boolean);
  return words.length ? words.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(" ") : "";
}
