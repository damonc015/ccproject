/** Joins class names, skipping falsy values (stands in for clsx). */
export const cn = (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(' ');
