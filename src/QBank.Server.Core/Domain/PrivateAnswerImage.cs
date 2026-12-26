using System.Buffers.Binary;
using SkiaSharp;

namespace QBank.Server.Domain;

/// <summary>Only still PNG and JPEG originals; strict container and size guards precede full native decoding.</summary>
public static class PrivateAnswerImage
{
    public const int MaximumBytes = 10 * 1024 * 1024;
    public const long MaximumPixels = 24_000_000;
    public const int MaximumDimension = 8192;
    private static readonly SemaphoreSlim DecodeSlots = new(2, 2);
    private static readonly byte[] PngSignature = [137,80,78,71,13,10,26,10];

    public static async Task<bool> ValidateAsync(byte[] bytes, string contentType, CancellationToken ct)
    {
        if (bytes.Length is < 16 or > MaximumBytes) return false;
        var dimensions = contentType switch
        {
            "image/png" => PngDimensions(bytes),
            "image/jpeg" => JpegDimensions(bytes),
            _ => null
        };
        if (dimensions is not { } d || !ValidDimensions(d.Width,d.Height)) return false;
        await DecodeSlots.WaitAsync(ct);
        try
        {
            using var data = SKData.CreateCopy(bytes);
            using var codec = SKCodec.Create(data);
            if (codec is null || codec.Info.Width != d.Width || codec.Info.Height != d.Height
                || codec.FrameCount > 1 || codec.EncodedFormat !=
                   (contentType == "image/png" ? SKEncodedImageFormat.Png : SKEncodedImageFormat.Jpeg)) return false;
            var info = new SKImageInfo(d.Width, d.Height, SKColorType.Rgba8888, codec.Info.AlphaType == SKAlphaType.Opaque ? SKAlphaType.Opaque : SKAlphaType.Unpremul);
            using var bitmap = new SKBitmap(info);
            return bitmap.GetPixels() != IntPtr.Zero && codec.GetPixels(info, bitmap.GetPixels()) == SKCodecResult.Success;
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException or OverflowException or NotSupportedException
                                   or DllNotFoundException or TypeInitializationException)
        {
            return false;
        }
        finally { DecodeSlots.Release(); }
    }

    private static bool ValidDimensions(int width,int height) =>
        width is > 0 and <= MaximumDimension && height is > 0 and <= MaximumDimension && (long)width * height <= MaximumPixels;

    private static (int Width,int Height)? PngDimensions(ReadOnlySpan<byte> b)
    {
        if (b.Length < 45 || !b[..8].SequenceEqual(PngSignature)) return null;
        var pos = 8; var dimensions = (Width:0,Height:0); var sawData = false; var chunks = 0;
        while (pos <= b.Length - 12 && ++chunks <= 4096)
        {
            uint n = BinaryPrimitives.ReadUInt32BigEndian(b.Slice(pos,4));
            if (n > (uint)(b.Length - pos - 12)) return null;
            var length = (int)n;
            var type = b.Slice(pos+4,4);
            var payload = b.Slice(pos+8,length);
            // CRC for every chunk prevents tolerant decoders from accepting damaged originals.
            var crc = Crc32(b.Slice(pos+4,4+length));
            if (BinaryPrimitives.ReadUInt32BigEndian(b.Slice(pos+8+length,4)) != crc) return null;
            if (chunks == 1)
            {
                if (!type.SequenceEqual("IHDR"u8) || length != 13) return null;
                dimensions = (BinaryPrimitives.ReadInt32BigEndian(payload),BinaryPrimitives.ReadInt32BigEndian(payload[4..]));
                if (!ValidDimensions(dimensions.Width,dimensions.Height)) return null;
            }
            else if (type.SequenceEqual("IHDR"u8)) return null;
            if (type.SequenceEqual("acTL"u8) || type.SequenceEqual("fcTL"u8) || type.SequenceEqual("fdAT"u8)
                // Compressed ancillary metadata is not needed for original visual scoring.
                || type.SequenceEqual("iCCP"u8) || type.SequenceEqual("zTXt"u8) || type.SequenceEqual("iTXt"u8)) return null;
            if (type.SequenceEqual("IDAT"u8)) sawData = true;
            pos += length+12;
            if (type.SequenceEqual("IEND"u8))
                return length == 0 && pos == b.Length && sawData ? dimensions : null;
        }
        return null;
    }

    private static readonly uint[] CrcTable = Enumerable.Range(0,256).Select(i =>
    {
        var c=(uint)i;
        for (int k=0;k<8;k++) c=(c&1)!=0 ? 0xedb88320u^(c>>1) : c>>1;
        return c;
    }).ToArray();
    private static uint Crc32(ReadOnlySpan<byte> data)
    {
        uint crc=0xffffffffu;
        foreach (var value in data) crc=(crc>>8)^CrcTable[(int)((crc^value)&255)];
        return ~crc;
    }

    private static (int Width,int Height)? JpegDimensions(ReadOnlySpan<byte> b)
    {
        if (b.Length < 32 || b[0]!=0xff || b[1]!=0xd8 || b[^2]!=0xff || b[^1]!=0xd9) return null;
        int pos=2; var dimensions=(Width:0,Height:0); int markers=0;
        while (pos < b.Length-2 && ++markers <= 4096)
        {
            if (b[pos++]!=0xff) return null;
            while (pos<b.Length && b[pos]==0xff) pos++;
            if (pos>=b.Length-2) return null;
            byte marker=b[pos++];
            if (marker is 0xd8 or 0xd9 or 0 or 1 or >=0xd0 and <=0xd7) return null;
            if (pos+2>b.Length-2) return null;
            int n=BinaryPrimitives.ReadUInt16BigEndian(b[pos..]);
            if (n<2 || n>b.Length-pos-2) return null;
            if (marker is 0xc0 or 0xc1 or 0xc2)
            {
                if(n<8 || dimensions.Width!=0) return null;
                dimensions=(BinaryPrimitives.ReadUInt16BigEndian(b[(pos+5)..]),
                            BinaryPrimitives.ReadUInt16BigEndian(b[(pos+3)..]));
                if(!ValidDimensions(dimensions.Width,dimensions.Height)) return null;
            }
            else if (marker is >=0xc0 and <=0xcf && marker is not (0xc4 or 0xcc)) return null;
            // Full entropy and subsequent progressive scans are validated by SKCodec.GetPixels.
            if (marker==0xda) return dimensions.Width>0 ? dimensions : null;
            pos+=n;
        }
        return null;
    }
}
