using System.Reflection;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class ProjectCommandResultMapperTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void CopiesEveryDomainResult(bool changed)
    {
        string[] envelope =
        [
            nameof(ProjectCommandResponse.ProjectSessionId), nameof(ProjectCommandResponse.PreviousRevision),
            nameof(ProjectCommandResponse.ProjectRevision), nameof(ProjectCommandResponse.IsDirty),
            nameof(ProjectCommandResponse.CanUndo), nameof(ProjectCommandResponse.CanRedo),
            nameof(ProjectCommandResponse.UndoName), nameof(ProjectCommandResponse.RedoName),
            nameof(ProjectCommandResponse.ChangeSet), nameof(ProjectCommandResponse.EventCursor),
            nameof(ProjectCommandResponse.ProtocolVersion), nameof(ProjectCommandResponse.EditResults),
        ];
        ProjectCommandResponse response = new("session", "1", "2", changed, true, false, false, null, null, new([], [], [], [], false));
        var domain = typeof(ProjectCommandResponse).GetProperties().Where(property => !envelope.Contains(property.Name)).ToArray();
        foreach (PropertyInfo property in domain)
        {
            // Unique non-null identities make a missing assignment distinguishable from a copied default.
            if (!property.PropertyType.IsValueType)
                property.SetValue(response, RuntimeHelpers.GetUninitializedObject(property.PropertyType));
        }

        ProjectEditResultDto edit = ProjectCommandResultMapper.ToEditResult(3, "lyrics.edit", response);
        Assert.Equal(3, edit.Index);
        Assert.Equal("lyrics.edit", edit.Type);
        foreach (PropertyInfo source in domain)
        {
            var target = typeof(ProjectEditResultDto).GetProperty(source.Name);
            Assert.True(target is not null, $"ProjectEditResultDto lacks {source.Name}");
            Assert.Equal(source.PropertyType, target.PropertyType);
            if (source.PropertyType.IsValueType) Assert.Equal(source.GetValue(response), target.GetValue(edit));
            else Assert.Same(source.GetValue(response), target.GetValue(edit));
        }
    }
}
