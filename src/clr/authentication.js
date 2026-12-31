// Protocol identifiers only. No transport is installed or configured here.
const SslProtocols = Object.freeze({
  None:0, Ssl2:12, Ssl3:48, Tls:192, Default:240, Tls11:768, Tls12:3072, Tls13:12288
});

export function authentication() {
  return {
    globals:{SslProtocols},
    member(value,key) {
      if (value === SslProtocols && Object.hasOwn(value,key))
        return {type:'SslProtocols',get:()=>value[key]};
    }
  };
}
