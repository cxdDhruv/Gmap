import { useState, useEffect, useRef } from "react";

export default function App() {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const debounceRef = useRef(null);
  const suggestionRequestRef = useRef(0);
  const wrapperRef = useRef(null);

  // Fetch live Google Maps suggestions while typing.
  useEffect(() => {
    const trimmedQuery = query.trim();
    const requestId = ++suggestionRequestRef.current;

    if (trimmedQuery.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }

    const controller = new AbortController();
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/suggest?q=${encodeURIComponent(trimmedQuery)}`, {
          signal: controller.signal,
        });
        const data = await res.json();

        if (requestId !== suggestionRequestRef.current) return;

        const nextSuggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
        setSuggestions(nextSuggestions);
        setShowSuggestions(nextSuggestions.length > 0);
      } catch (err) {
        if (err.name !== "AbortError") {
          setSuggestions([]);
          setShowSuggestions(false);
        }
      }
    }, 450);

    return () => {
      clearTimeout(debounceRef.current);
      controller.abort();
    };
  }, [query]);

  // Close suggestions on outside click
  useEffect(() => {
    const handler = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const pickSuggestion = (suggestion) => {
    const value = typeof suggestion === "string" ? suggestion : suggestion.value;
    setQuery(value);
    setSuggestions([]);
    setShowSuggestions(false);
  };

  const search = async (q) => {
    const searchQuery = q || query;
    if (!searchQuery.trim()) return;
    setLoading(true);
    setResult(null);
    setError("");
    setCopied(false);
    setShowSuggestions(false);

    try {
      const res = await fetch("/api/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: searchQuery }),
      });
      const data = await res.json();
      if (res.ok) {
        setResult(data);
      } else {
        setError(data.error || "Something went wrong.");
      }
    } catch {
      setError("Could not reach the server. Is it running?");
    }

    setLoading(false);
  };

  const copy = async () => {
    await navigator.clipboard.writeText(`${result.lat}, ${result.lng}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{ maxWidth: 520, margin: "48px auto", padding: "0 16px", fontFamily: "monospace" }}>
      <h2 style={{ marginBottom: 4 }}>Maps Coordinate Extractor</h2>
      <p style={{ fontSize: 12, color: "#555", marginBottom: 20 }}>
        Opens Google Maps in a headless browser, searches your location, and extracts the coordinates from the URL.
      </p>

      <hr style={{ marginBottom: 20 }} />

      {/* Search input with suggestions */}
      <div ref={wrapperRef} style={{ position: "relative", marginBottom: 12 }}>
        <input
          value={query}
          onChange={(e) => { setQuery(e.target.value); setResult(null); setError(""); }}
          onKeyDown={(e) => e.key === "Enter" && !loading && search()}
          onFocus={() => suggestions.length > 0 && setShowSuggestions(true)}
          placeholder="Type a location..."
          style={{ width: "100%", padding: "7px 8px", fontSize: 14, boxSizing: "border-box", fontFamily: "monospace" }}
        />
        {showSuggestions && suggestions.length > 0 && (
          <ul style={{
            position: "absolute", top: "100%", left: 0, right: 0,
            margin: 0, padding: 0, listStyle: "none",
            border: "1px solid #ccc", background: "#fff",
            zIndex: 10, maxHeight: 220, overflowY: "auto",
          }}>
            {suggestions.map((s, i) => {
              const title = typeof s === "string" ? s : s.title;
              const detail = typeof s === "string" ? "" : s.detail;

              return (
              <li
                key={`${title}-${detail}-${i}`}
                onMouseDown={() => pickSuggestion(s)}
                style={{
                  padding: "7px 10px", fontSize: 12, cursor: "pointer",
                  borderBottom: i < suggestions.length - 1 ? "1px solid #eee" : "none",
                  lineHeight: 1.35,
                }}
                onMouseEnter={e => e.currentTarget.style.background = "#f5f5f5"}
                onMouseLeave={e => e.currentTarget.style.background = "#fff"}
              >
                <div>{title}</div>
                {detail && (
                  <div style={{ color: "#666", fontSize: 11, marginTop: 2 }}>{detail}</div>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </div>

      <button
        onClick={() => search()}
        disabled={loading || !query.trim()}
        style={{ padding: "7px 18px", fontSize: 14, cursor: loading ? "default" : "pointer", fontFamily: "monospace" }}
      >
        {loading ? "Opening Google Maps..." : "Search"}
      </button>

      {loading && (
        <p style={{ fontSize: 12, color: "#555", marginTop: 10 }}>
          Launching headless browser, opening google.com/maps, searching, and extracting URL...
        </p>
      )}

      <hr style={{ margin: "20px 0" }} />

      {error && (
        <p style={{ fontSize: 13 }}>Error: {error}</p>
      )}

      {result && (
        <div>
          <p style={{ fontSize: 11, wordBreak: "break-all", color: "#333" }}>
            <b>Google Maps URL:</b><br />{result.url}
          </p>
          <p style={{ fontSize: 14, margin: "10px 0 4px" }}><b>Latitude:</b> {result.lat}</p>
          <p style={{ fontSize: 14, margin: "0 0 12px" }}><b>Longitude:</b> {result.lng}</p>
          <button
            onClick={copy}
            style={{ padding: "6px 14px", fontSize: 13, cursor: "pointer", fontFamily: "monospace", marginRight: 8 }}
          >
            {copied ? "Copied!" : "Copy lat, lng"}
          </button>
          <a
            href={`https://www.google.com/maps?q=${result.lat},${result.lng}`}
            target="_blank"
            rel="noreferrer"
            style={{ fontSize: 13 }}
          >
            Open in Google Maps
          </a>
        </div>
      )}
    </div>
  );
}
