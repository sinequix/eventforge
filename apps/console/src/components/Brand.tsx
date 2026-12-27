export function Brand() {
  return (
    <div className="flex items-center gap-3">
      <div className="brand-mark grid h-10 w-10 place-items-center rounded-xl">
        {/* The desktop build loads from file://, so the path follows the build's base. */}
        <img
          className="h-7 w-7"
          src={`${import.meta.env.BASE_URL}eventforge-mark.svg`}
          alt=""
          aria-hidden="true"
        />
      </div>
      <div>
        <h1 className="font-semibold tracking-tight">EventForge</h1>
        <p className="brand-subtitle text-xs">Autonomous engineering operations</p>
      </div>
    </div>
  );
}
