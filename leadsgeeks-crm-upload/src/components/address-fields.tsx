"use client";
import { useState } from "react";
import { COUNTRIES, POSTAL_PATTERN, POSTAL_PLACEHOLDER, asCountry, postalLabel, regionLabel, regionsOf, type Country } from "@/lib/address";

/**
 * Country, state/province and ZIP/postal code, for the New account wizard and Edit details. Changing the country
 * swaps the state list for the province list and the ZIP field for a postal code field. Each is a form-grid cell.
 */
export function AddressFields({ idPrefix, country: initialCountry, state, zip, required = false }: { idPrefix?: string; country?: string | null; state?: string | null; zip?: string | null; required?: boolean }) {
  const [country, setCountry] = useState<Country>(asCountry(initialCountry));
  const start = asCountry(initialCountry);
  const id = (n: string) => (idPrefix ? `${idPrefix}${n}` : undefined);
  return (
    <>
      <div className="field">
        <label htmlFor={id("country")}>Country{required ? " *" : ""}</label>
        <select id={id("country")} name="country" value={country} onChange={(e) => setCountry(asCountry(e.target.value))}>
          {COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor={id("state")}>{regionLabel(country)}{required ? " *" : ""}</label>
        {/* keyed by country: a state picked for one country is never sent for the other */}
        <select key={country} id={id("state")} name="state" required defaultValue={country === start ? state ?? "" : ""}>
          <option value="">Choose {regionLabel(country).toLowerCase()}…</option>
          {regionsOf(country).map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor={id("zip")}>{postalLabel(country)}</label>
        <input
          key={country}
          type="text"
          id={id("zip")}
          name="zip"
          defaultValue={country === start ? zip ?? "" : ""}
          placeholder={POSTAL_PLACEHOLDER[country]}
          inputMode={country === "US" ? "numeric" : "text"}
          autoCapitalize={country === "CA" ? "characters" : undefined}
          pattern={POSTAL_PATTERN[country]}
          title={country === "CA" ? "Canadian postal code, like A1A 1A1" : "5-digit ZIP, or ZIP+4 like 12345-6789"}
          maxLength={10}
        />
      </div>
    </>
  );
}
