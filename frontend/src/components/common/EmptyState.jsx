import { Link } from 'react-router-dom';

function ActionControl({ spec, primary }) {
  if (!spec) return null;
  const baseCls = primary
    ? 'inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-mint-500 hover:bg-mint-400 text-navy-950 font-bold rounded-xl text-sm shadow-lg shadow-mint-500/20 transition-all min-h-[2.5rem] cursor-pointer'
    : 'inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-mint-500/10 hover:bg-mint-500/20 text-mint-600 dark:text-mint-300 border border-mint-500/30 font-semibold rounded-xl text-sm transition-all min-h-[2.5rem] cursor-pointer';

  if (spec.to) {
    return (
      <Link to={spec.to} className={baseCls}>
        {spec.icon}
        <span>{spec.label}</span>
      </Link>
    );
  }
  return (
    <button type="button" onClick={spec.onClick} className={baseCls}>
      {spec.icon}
      <span>{spec.label}</span>
    </button>
  );
}

/**
 * Reusable empty state with icon, informative title, contextual description,
 * and one or more clear next-step actions.
 */
export default function EmptyState({
  icon,
  title,
  description,
  action,
  secondaryAction,
  variant = 'dark',
  compact = false,
  className = ''
}) {
  const containerCls = variant === 'light'
    ? 'bg-white border border-gray-100 rounded-2xl shadow-sm text-center'
    : 'bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-800 rounded-2xl shadow-sm text-center';
  const titleCls = variant === 'light'
    ? 'text-base sm:text-lg font-bold text-gray-800'
    : 'text-base sm:text-lg font-bold text-slate-900 dark:text-white';
  const descCls = variant === 'light'
    ? 'text-xs sm:text-sm text-gray-500 max-w-md mx-auto mt-1.5'
    : 'text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto mt-1.5';
  const iconBoxCls = variant === 'light'
    ? 'w-14 h-14 mx-auto mb-3 rounded-2xl bg-primary-50 text-primary-600 flex items-center justify-center text-2xl'
    : 'w-14 h-14 mx-auto mb-3 rounded-2xl bg-mint-500/10 border border-mint-500/20 text-mint-500 dark:text-mint-400 flex items-center justify-center text-2xl';

  return (
    <div
      role="status"
      className={`${containerCls} ${compact ? 'py-8 px-4' : 'py-12 sm:py-14 px-5'} ${className}`}
    >
      {icon && (
        <div className={iconBoxCls} aria-hidden="true">
          {typeof icon === 'string' ? <span>{icon}</span> : icon}
        </div>
      )}
      {title && <h3 className={titleCls}>{title}</h3>}
      {description && <p className={descCls}>{description}</p>}
      {(action || secondaryAction) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {secondaryAction && <ActionControl spec={secondaryAction} primary={false} />}
          {action && <ActionControl spec={action} primary />}
        </div>
      )}
    </div>
  );
}
