interface Props {
  profile: string;
  onChange: (p: string) => void;
}

export function ProfileSelector({ profile, onChange }: Props) {
  return (
    <select value={profile} onChange={(e) => onChange(e.target.value)} className="profile-select">
      <option value="balanced">⚖️ Balanced</option>
      <option value="concise">⚡ Concise</option>
      <option value="detailed">📚 Detailed</option>
    </select>
  );
}