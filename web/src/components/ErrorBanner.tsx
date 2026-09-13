import { AlertIcon } from "./Icons.js";

interface Props {
  message: string;
  stale: boolean;
}

export function ErrorBanner({ message, stale }: Props) {
  return (
    <div className="banner banner--error" role="alert">
      <AlertIcon />
      <span>
        {message}
        {stale && " · showing the last data that loaded"}
      </span>
    </div>
  );
}
