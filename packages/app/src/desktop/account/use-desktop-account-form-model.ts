import { useEffect, useState } from "react";
import { createDesktopAccountFormOwner } from "./desktop-account-form-model";
import { signInAccountGoogle, signInAccountMicrosoft } from "./desktop-account";
import { setDesktopAccountSnapshot } from "./desktop-account-session";

export function useDesktopAccountFormModel() {
  const [model] = useState(() =>
    createDesktopAccountFormOwner({
      google: signInAccountGoogle,
      microsoft: signInAccountMicrosoft,
      signedIn: setDesktopAccountSnapshot,
    }),
  );

  useEffect(() => model.attach(), [model]);
  return model;
}
