interface Props {
  provider: "Anthropic" | "OpenAI";
  /** Extra words after the provider, such as a per-call price. */
  detail?: string | undefined;
}

/** Marks a setting or rule field that spends API credits, and with whom. */
export function CreditsChip({ provider, detail }: Props) {
  return (
    <span
      className="chip chip--credits"
      title={`This setting spends ${provider} API credits${detail ? `: ${detail}` : ""}`}
    >
      {provider} credits{detail ? ` · ${detail}` : ""}
    </span>
  );
}
