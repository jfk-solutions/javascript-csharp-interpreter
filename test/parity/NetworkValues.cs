using System;
using System.Net;
using System.Net.WebSockets;
using System.Net.Security;
using System.Security.Cryptography.X509Certificates;

public class NetworkValues
{
    public string CertificateAlias() => X509ContentType.Pkcs12.ToString();
    public string KeyStorageOptions() {
        X509KeyStorageFlags flags = X509KeyStorageFlags.Exportable | X509KeyStorageFlags.EphemeralKeySet;
        return flags.ToString();
    }
    public string CertificatePolicy() {
        SslPolicyErrors errors = SslPolicyErrors.RemoteCertificateNameMismatch | SslPolicyErrors.RemoteCertificateChainErrors;
        return $"{errors}/{errors.HasFlag(SslPolicyErrors.RemoteCertificateNameMismatch)}";
    }
    public string StatusAlias() => HttpStatusCode.TemporaryRedirect.ToString();
    public string NullableCode()
    {
        HttpStatusCode? code = HttpStatusCode.Gone;
        return "Response " + code;
    }
    public string StatusAppend()
    {
        var text = "Response ";
        text += HttpStatusCode.Accepted;
        return text;
    }
    public string BoxedStatus()
    {
        object code = HttpStatusCode.BadRequest;
        return "Boxed " + code;
    }
    public string StatusNumber() => "Code " + (int)HttpStatusCode.Created;
    public string StatusName() => HttpStatusCode.NotFound.ToString();
    public int StatusCount() => Enum.GetNames(typeof(HttpStatusCode)).Length;
    public string ResponseCode() => new System.Net.Http.HttpResponseMessage(HttpStatusCode.Created).StatusCode + ":ok";
    public bool ChangeStatus() {
        using var response = new System.Net.Http.HttpResponseMessage();
        response.StatusCode = HttpStatusCode.NotFound;
        return !response.IsSuccessStatusCode && (int)response.StatusCode == 404;
    }
    public string Address() => IPEndPoint.Parse("127.0.0.1:8080").ToString();
    public string AddressV6() => IPEndPoint.Parse("[::1]:443").ToString();
    public string MissingPort() => IPEndPoint.Parse("::1").ToString();
    public bool Invalid() => !IPEndPoint.TryParse("localhost:90", out var value) && value == null;
    public bool InvalidPort() => !IPEndPoint.TryParse("192.0.2.1:65536", out var value) && value == null;
    public bool ChangeAddress()
    {
        var ep = new IPEndPoint(IPAddress.Any, 0);
        ep.Address = IPAddress.IPv6Loopback;
        ep.Port = IPEndPoint.MaxPort;
        return ep.Equals(IPEndPoint.Parse("[::1]:65535"));
    }

    public string TextFrame()
    {
        var result = new WebSocketReceiveResult(5, WebSocketMessageType.Text, true);
        return result.MessageType.ToString() + ":" + result.Count + ":" + result.EndOfMessage;
    }
    public bool CloseFrame()
    {
        var result = new WebSocketReceiveResult(0, WebSocketMessageType.Close, true,
            WebSocketCloseStatus.NormalClosure, "done");
        return result.CloseStatus == WebSocketCloseStatus.NormalClosure && result.CloseStatusDescription == "done";
    }
    public int FrameBuffer()
    {
        var slice = WebSocket.CreateServerBuffer(64);
        slice.Array![slice.Offset] = 9;
        return slice.Count + slice.Array[0];
    }
    public int ValueFrame() => new ValueWebSocketReceiveResult(7, WebSocketMessageType.Binary, false).Count;
    public string Rejected()
    {
        try { _ = new WebSocketReceiveResult(-1, WebSocketMessageType.Text, false); }
        catch (ArgumentOutOfRangeException error) { return error.ParamName!; }
        return "unexpected";
    }
}
