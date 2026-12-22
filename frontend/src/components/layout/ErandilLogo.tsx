export function ErandilLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      viewBox="12 20 76 60"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Top Electric Blue Wing + Left Tail */}
      <polygon points="54,28.4 80.6,28.4 72.6,38.4 46,38.4" fill="#2E7CF6" />
      <polygon points="19.4,38.4 46,38.4 40.7,45 19.4,45" fill="#2E7CF6" />

      {/* Middle Cyan Wing + Left Tail */}
      <polygon points="40.7,45 67.3,45 59.3,55 32.7,55" fill="#18CBEF" />
      <polygon points="19.4,55 32.7,55 27.4,61.6 19.4,61.6" fill="#18CBEF" />

      {/* Bottom Silver-White Base */}
      <polygon points="27.4,61.6 72.2,61.6 64.2,71.6 19.4,71.6" fill="#EAEFF5" />
    </svg>
  );
}
