import * as React from "react";
import { Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  WheelPicker,
  WheelPickerWrapper,
  type WheelPickerOption,
} from "@/components/wheel-picker";

export interface TimePickerProps {
  value?: string; // Format "HH:mm" (24-hour)
  onChange?: (time: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
  slots?: string[];
  disabledSlots?: string[];
  isTimeDisabled?: (time: string) => boolean;
  minTime?: string; // Format "HH:mm" (24-hour), e.g. "14:00"
  maxTime?: string; // Format "HH:mm" (24-hour), e.g. "20:00"
}

const BASE_MINUTES = ["00", "15", "30", "45"];

function to24Hour(h12Str: string, p: "AM" | "PM") {
  const h12 = parseInt(h12Str, 10) || 12;
  let h24 = h12 % 12;
  if (p === "PM") h24 += 12;
  return String(h24).padStart(2, "0");
}

function formatTime12h(timeStr: string) {
  if (!timeStr) return "";
  const [hStr, mStr] = timeStr.split(":");
  const h = parseInt(hStr, 10);
  if (isNaN(h)) return timeStr;
  const period = h >= 12 ? "PM" : "AM";
  const displayH = h % 12 === 0 ? 12 : h % 12;
  return `${displayH}:${mStr || "00"} ${period}`;
}

export function TimePicker({
  value = "10:00",
  onChange,
  placeholder = "Select time",
  className,
  disabled,
  id,
  disabledSlots,
  isTimeDisabled,
  minTime,
  maxTime,
}: TimePickerProps) {
  const [open, setOpen] = React.useState(false);

  const clampTime = React.useCallback(
    (t: string) => {
      let next = t;
      if (minTime && next < minTime) next = minTime;
      if (maxTime && next > maxTime) next = maxTime;
      return next;
    },
    [minTime, maxTime],
  );

  // Auto-correct to [minTime, maxTime] if current value is out of bounds
  React.useEffect(() => {
    if (!value) return;
    const clamped = clampTime(value);
    if (clamped !== value) {
      onChange?.(clamped);
    }
  }, [clampTime, value, onChange]);

  const effectiveValue = clampTime(value || "10:00");
  const [currentH, rawM] = effectiveValue.split(":");
  const parsedH = parseInt(currentH, 10);
  const hourNum = Number.isNaN(parsedH) ? 10 : parsedH;
  const currentM = rawM || "00";
  const rawPeriod: "AM" | "PM" = hourNum >= 12 ? "PM" : "AM";
  const period: "AM" | "PM" =
    minTime && minTime >= "12:00" && rawPeriod === "AM"
      ? "PM"
      : maxTime && maxTime < "12:00" && rawPeriod === "PM"
        ? "AM"
        : rawPeriod;
  const hour12 = String(hourNum % 12 === 0 ? 12 : hourNum % 12);

  const periodOptions = React.useMemo<WheelPickerOption<"AM" | "PM">[]>(() => {
    return [
      { value: "AM", label: "AM", disabled: Boolean(minTime && minTime >= "12:00") },
      { value: "PM", label: "PM", disabled: Boolean(maxTime && maxTime < "12:00") },
    ];
  }, [minTime, maxTime]);

  const hourOptions = React.useMemo<WheelPickerOption<string>[]>(() => {
    const minH = minTime ? parseInt(minTime.split(":")[0], 10) : 0;
    const maxH = maxTime ? parseInt(maxTime.split(":")[0], 10) : 23;
    return Array.from({ length: 12 }, (_, i) => {
      const h12 = String(i + 1);
      const h24 = parseInt(to24Hour(h12, period), 10);
      const outOfRange = Boolean((minTime && h24 < minH) || (maxTime && h24 > maxH));
      return {
        value: h12,
        label: h12.padStart(2, "0"),
        disabled: outOfRange,
      };
    });
  }, [minTime, maxTime, period]);

  const minuteOptions = React.useMemo<WheelPickerOption<string>[]>(() => {
    const mins = BASE_MINUTES.includes(currentM)
      ? BASE_MINUTES
      : [...BASE_MINUTES, currentM].sort();
    return mins.map((m) => {
      const timeStr = `${String(hourNum).padStart(2, "0")}:${m}`;
      const outOfRange = Boolean((minTime && timeStr < minTime) || (maxTime && timeStr > maxTime));
      return {
        value: m,
        label: m,
        disabled: outOfRange,
      };
    });
  }, [currentM, hourNum, minTime, maxTime]);

  const setHour = (h12Str: string) => {
    onChange?.(clampTime(`${to24Hour(h12Str, period)}:${currentM}`));
  };

  const setMinute = (m: string) => {
    onChange?.(clampTime(`${String(hourNum).padStart(2, "0")}:${m}`));
  };

  const setPeriod = (p: "AM" | "PM") => {
    onChange?.(clampTime(`${to24Hour(hour12, p)}:${currentM}`));
  };

  const isPastTime = Boolean(minTime && value && value < minTime);
  const isAfterMax = Boolean(maxTime && value && value > maxTime);
  const timeUnavailable =
    isPastTime ||
    isAfterMax ||
    (isTimeDisabled ? isTimeDisabled(value) : Boolean(disabledSlots?.includes(value)));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          className={cn(
            "w-full min-w-0 justify-start text-left font-normal h-9 rounded-lg border-border/80 bg-background/90 px-2 sm:px-2.5 text-xs sm:text-sm",
            !value && "text-muted-foreground",
            className,
          )}
        >
          <Clock className="mr-1 sm:mr-1.5 h-3.5 w-3.5 shrink-0 opacity-70" />
          <span className="truncate flex-1 whitespace-nowrap tabular-nums">
            {effectiveValue ? formatTime12h(effectiveValue) : placeholder}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3" align="start">
        <div className="space-y-3">
          <div className="flex items-center justify-between border-b pb-2">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Select Time
            </span>
            <span className="font-mono text-sm font-bold text-foreground tabular-nums">
              {formatTime12h(effectiveValue)}
            </span>
          </div>

          <WheelPickerWrapper className="w-full border-border/80 bg-muted/20">
            <WheelPicker
              options={hourOptions}
              value={hour12}
              onValueChange={setHour}
              infinite={!minTime && !maxTime}
              visibleCount={12}
              optionItemHeight={32}
            />
            <WheelPicker
              options={minuteOptions}
              value={currentM}
              onValueChange={setMinute}
              infinite={!minTime && !maxTime}
              visibleCount={12}
              optionItemHeight={32}
            />
            <WheelPicker
              options={periodOptions}
              value={period}
              onValueChange={setPeriod}
              infinite={false}
              visibleCount={12}
              optionItemHeight={32}
            />
          </WheelPickerWrapper>

          {timeUnavailable && (
            <p className="text-center text-[11px] font-medium text-destructive">
              {isPastTime
                ? "Times in the past cannot be booked"
                : isAfterMax
                  ? "Outside operating hours"
                  : "This time slot is unavailable"}
            </p>
          )}

          <Button
            type="button"
            size="sm"
            className="w-full text-xs h-8"
            disabled={timeUnavailable}
            onClick={() => setOpen(false)}
          >
            Apply time
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
