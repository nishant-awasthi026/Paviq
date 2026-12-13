import type { ReactNode } from "react"

import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "@/components/reui/number-field"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"

export function LabelWithHint({ htmlFor, label, hint }: { htmlFor: string; label: ReactNode; hint?: ReactNode }) {
  return (
    <Label htmlFor={htmlFor} className="gap-2 text-[13px] font-medium text-ink">
      {label}
      {hint ? <span className="font-normal text-sub">{hint}</span> : null}
    </Label>
  )
}

/** A number with − and + steps (ReUI Number Field), labelled above */
export function NumberInput({
  id,
  label,
  hint,
  value,
  onChange,
  min,
  max,
  step = 1,
  placeholder,
  className,
}: {
  id: string
  label: ReactNode
  hint?: ReactNode
  value: number | null
  onChange: (value: number | null) => void
  min?: number
  max?: number
  step?: number
  placeholder?: string
  className?: string
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <LabelWithHint htmlFor={id} label={label} hint={hint} />
      <NumberField id={id} value={value} onValueChange={(v) => onChange(v)} min={min} max={max} step={step} size="lg">
        <NumberFieldGroup className="w-full rounded-md border-input bg-input/30">
          <NumberFieldDecrement aria-label="Decrease" />
          <NumberFieldInput placeholder={placeholder} className="tnum" />
          <NumberFieldIncrement aria-label="Increase" />
        </NumberFieldGroup>
      </NumberField>
    </div>
  )
}

/** A labelled single choice (shadcn Select on Base UI) */
export function ChoiceInput<T extends string>({
  id,
  label,
  hint,
  value,
  onChange,
  options,
  className,
}: {
  id: string
  label: ReactNode
  hint?: ReactNode
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string }[]
  className?: string
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <LabelWithHint htmlFor={id} label={label} hint={hint} />
      <Select items={options} value={value} onValueChange={(v) => v != null && onChange(v as T)}>
        <SelectTrigger id={id} className="h-9 w-full rounded-md">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
